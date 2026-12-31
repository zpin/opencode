export const verbosityLevels = ["low", "diffs", "medium", "high"] as const
export type Verbosity = (typeof verbosityLevels)[number]
export const defaultVerbosity: Verbosity = "diffs"
