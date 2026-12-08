import { setDefaultTimeout } from "bun:test";

// Roslyn analysis and CLI integration suites legitimately run longer than Bun's 5 s default.
setDefaultTimeout(180_000);
