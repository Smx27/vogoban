using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Build.Locator;

namespace Vogoban.Roslyn;

public sealed class EvaluatedFramework
{
    public required string TargetFramework { get; init; }
    public List<string> TargetFrameworks { get; init; } = new();
    public string? TargetPath { get; init; }
    public List<string> Compile { get; init; } = new();
    public List<string> Usings { get; init; } = new();
    public List<string> DefineConstants { get; init; } = new();
    public List<PackageUse> PackageReferences { get; init; } = new();
    public List<string> ProjectReferences { get; init; } = new();
    public List<string> FrameworkReferences { get; init; } = new();
    public string? LangVersion { get; init; }
    public string? Nullable { get; init; }
    public string? OutputType { get; init; }
    public string? AssemblyName { get; init; }
    public string? ProjectAssetsFile { get; init; }
    public List<string> InternalsVisibleTo { get; init; } = new();
}

public sealed class PackageUse
{
    public required string Name { get; init; }
    public string? Version { get; init; }
}

public static class MsBuildEvaluation
{
    private static string? _unavailable;
    private static bool _registered;

    public static string? Initialize(string repositoryRoot)
    {
        if (_registered || _unavailable != null) return _unavailable;
        try
        {
            var instances = MSBuildLocator.QueryVisualStudioInstances().OrderByDescending(i => i.Version).ToList();
            var globalJsonPath = Path.Combine(repositoryRoot, "global.json");
            var globalJson = File.Exists(globalJsonPath) ? File.ReadAllText(globalJsonPath) : null;
            JsonElement? sdk = null;
            if (globalJson != null)
            {
                var root = JsonDocument.Parse(globalJson).RootElement;
                if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("sdk", out var sdkElement) && sdkElement.ValueKind == JsonValueKind.Object) sdk = sdkElement;
            }
            var requested = sdk?.TryGetProperty("version", out var versionElement) == true ? versionElement.GetString() : null;
            var rollForward = sdk?.TryGetProperty("rollForward", out var roll) == true ? roll.GetString() : "patch";
            var instance = instances.Where(i => SdkMatches(i.Version, requested, rollForward)).FirstOrDefault();
            if (instance == null)
            {
                var installed = string.Join(", ", instances.Select(i => $"{i.Version} ({i.MSBuildPath})"));
                var dotnetRoot = Environment.GetEnvironmentVariable("VOGOBAN_DOTNET_ROOT") ?? Environment.GetEnvironmentVariable("DOTNET_ROOT") ?? "<unset>";
                return _unavailable = $"no installed .NET SDK matches requested SDK {requested ?? "<latest>"} (rollForward={rollForward}); repository={repositoryRoot}; global.json={globalJsonPath} ({globalJson ?? "not present"}); DOTNET_ROOT={dotnetRoot}; installed SDKs={installed}";
            }
            Environment.SetEnvironmentVariable("MSBuildSDKsPath", Path.Combine(instance.MSBuildPath, "Sdks"));
            Environment.SetEnvironmentVariable("MSBuildExtensionsPath", instance.MSBuildPath);
            Environment.SetEnvironmentVariable("MSBUILD_EXE_PATH", Path.Combine(instance.MSBuildPath, "MSBuild.dll"));
            MSBuildLocator.RegisterInstance(instance);
            _registered = true;
            return null;
        }
        catch (Exception ex)
        {
            return _unavailable = $"MSBuild evaluation unavailable: {ex.Message}";
        }
    }

    private static bool SdkMatches(Version candidate, string? requestedText, string? rollForward)
    {
        if (requestedText == null) return true;
        var parts = requestedText.Split('.');
        if (parts.Length < 2 || !int.TryParse(parts[0], out var major) || !int.TryParse(parts[1], out var minor)) return false;
        var wildcard = parts.Length < 3 || parts[2].Equals("x", StringComparison.OrdinalIgnoreCase);
        var patch = !wildcard && int.TryParse(parts[2], out var parsedPatch) ? parsedPatch : 0;
        var requested = new Version(major, minor, patch);
        var comparison = candidate.CompareTo(requested);
        return (rollForward ?? "patch") switch
        {
            "disable" => candidate.Major == major && candidate.Minor == minor && (wildcard || candidate.Build == patch),
            "patch" or "latestPatch" => candidate.Major == major && candidate.Minor == minor
                && (wildcard || candidate.Build / 100 == patch / 100) && (wildcard || candidate.Build >= patch),
            "feature" or "latestFeature" => candidate.Major == major && candidate.Minor == minor
                && (wildcard || candidate.Build / 100 >= patch / 100) && comparison >= 0,
            "latestMinor" or "minor" => candidate.Major == major && candidate.Minor >= minor,
            "latestMajor" or "major" => comparison >= 0,
            _ => candidate.Major == major && candidate.Minor == minor && (wildcard || candidate.Build >= patch),
        };
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static EvaluatedFramework Evaluate(string projectPath, string targetFramework) => Evaluator.Evaluate(projectPath, targetFramework);

    public static string? ReferenceOutput(string projectPath, TargetFramework consumer)
    {
        var evaluated = Evaluate(projectPath, "");
        var frameworks = evaluated.TargetFrameworks.Count > 0 ? evaluated.TargetFrameworks : new List<string> { evaluated.TargetFramework };
        var selected = frameworks.FirstOrDefault(f => f == consumer.Moniker)
            ?? frameworks.Select(TargetFramework.Parse)
                .Where(f => f.Family == consumer.Family && f.Version <= consumer.Version && !f.Moniker.Contains('-'))
                .OrderByDescending(f => f.Version).Select(f => f.Moniker).FirstOrDefault()
            ?? frameworks.Select(TargetFramework.Parse)
                .Where(f => f.Family == "netstandard" && (consumer.Family == "net" || consumer.Family == "netcoreapp")
                    && f.Version <= (consumer.Family == "net" || consumer.Version >= new Version(3, 0) ? new Version(2, 1) : consumer.Version >= new Version(2, 0) ? new Version(2, 0) : new Version(1, 6)))
                .OrderByDescending(f => f.Version).Select(f => f.Moniker).FirstOrDefault();
        if (selected == null) return null;
        if (selected != evaluated.TargetFramework) evaluated = Evaluate(projectPath, selected);
        return evaluated.TargetPath is { } output && File.Exists(output) ? output : null;
    }

    private static class Evaluator
    {
        private static readonly Microsoft.Build.Evaluation.ProjectCollection Collection = new();

        public static EvaluatedFramework Evaluate(string projectPath, string targetFramework)
        {
            var globals = new Dictionary<string, string>
            {
                ["Configuration"] = "Debug",
                ["DesignTimeBuild"] = "true",
            };
            if (targetFramework.Length > 0) globals["TargetFramework"] = targetFramework;
            var project = new Microsoft.Build.Evaluation.Project(projectPath, globals, null, Collection, Microsoft.Build.Evaluation.ProjectLoadSettings.IgnoreMissingImports | Microsoft.Build.Evaluation.ProjectLoadSettings.IgnoreInvalidImports);
            try
            {
                var dir = Path.GetDirectoryName(projectPath)!;
                string Full(string include) => Path.GetFullPath(Path.Combine(dir, include));
                var central = project.GetItems("PackageVersion").ToDictionary(i => i.EvaluatedInclude, i => i.GetMetadataValue("Version"), StringComparer.OrdinalIgnoreCase);
                return new EvaluatedFramework
                {
                    TargetFramework = project.GetPropertyValue("TargetFramework"),
                    TargetFrameworks = project.GetPropertyValue("TargetFrameworks").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList(),
                    TargetPath = NullIfEmpty(project.GetPropertyValue("TargetPath")),
                    Compile = project.GetItems("Compile").Select(i => Full(i.EvaluatedInclude)).Where(p => p.EndsWith(".cs", StringComparison.OrdinalIgnoreCase)).Distinct().OrderBy(p => p, StringComparer.Ordinal).ToList(),
                    Usings = project.GetItems("Using")
                        .Where(i => string.IsNullOrEmpty(i.GetMetadataValue("Alias")) && !string.Equals(i.GetMetadataValue("Static"), "true", StringComparison.OrdinalIgnoreCase))
                        .Select(i => i.EvaluatedInclude).Distinct().OrderBy(u => u, StringComparer.Ordinal).ToList(),
                    DefineConstants = project.GetPropertyValue("DefineConstants").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Distinct().ToList(),
                    PackageReferences = project.GetItems("PackageReference")
                        .Select(i => new PackageUse
                        {
                            Name = i.EvaluatedInclude,
                            Version = NullIfEmpty(i.GetMetadataValue("Version")) ?? (central.TryGetValue(i.EvaluatedInclude, out var v) ? NullIfEmpty(v) : null),
                        })
                        .GroupBy(p => p.Name, StringComparer.OrdinalIgnoreCase).Select(g => g.First()).OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToList(),
                    ProjectReferences = project.GetItems("ProjectReference")
                        .Where(i => !string.Equals(i.GetMetadataValue("ReferenceOutputAssembly"), "false", StringComparison.OrdinalIgnoreCase))
                        .Select(i => Full(i.EvaluatedInclude)).Distinct().OrderBy(p => p, StringComparer.Ordinal).ToList(),
                    FrameworkReferences = project.GetItems("FrameworkReference").Select(i => i.EvaluatedInclude).Distinct().OrderBy(p => p, StringComparer.Ordinal).ToList(),
                    LangVersion = NullIfEmpty(project.GetPropertyValue("LangVersion")),
                    Nullable = NullIfEmpty(project.GetPropertyValue("Nullable")),
                    OutputType = NullIfEmpty(project.GetPropertyValue("OutputType")),
                    AssemblyName = NullIfEmpty(project.GetPropertyValue("AssemblyName")),
                    ProjectAssetsFile = NullIfEmpty(project.GetPropertyValue("ProjectAssetsFile")),
                    InternalsVisibleTo = string.Equals(project.GetPropertyValue("GenerateAssemblyInfo"), "false", StringComparison.OrdinalIgnoreCase)
                        ? new()
                        : project.GetItems("InternalsVisibleTo").Select(i => i.EvaluatedInclude).Distinct().OrderBy(n => n, StringComparer.Ordinal).ToList(),
                };
            }
            finally
            {
                Collection.UnloadProject(project);
            }
        }

        private static string? NullIfEmpty(string? value) => string.IsNullOrWhiteSpace(value) ? null : value;
    }
}
