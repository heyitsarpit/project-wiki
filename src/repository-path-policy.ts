/** Exact directory names reserved for dependencies, generated output, and local tool state. */
const ignoredDirectoryNames = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pnpm-store",
  "bower_components",
  "build",
  "dist",
  "out",
  "target",
  "coverage",
  ".nyc_output",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".angular",
  ".cache",
  ".turbo",
  ".parcel-cache",
  ".vite",
  ".npm",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nox",
  ".gradle",
]);

/** Shared by discovery, watchers, and write admission so ignored artifacts cannot disappear. */
export function isPrunedDirectory(path: string): boolean {
  const segments = path.split("/");
  return (
    segments.some((segment) => ignoredDirectoryNames.has(segment)) ||
    segments.some(
      (segment, index) =>
        ([".agents", ".claude", ".cursor", ".github"].includes(segment) &&
          segments[index + 1] === "skills") ||
        (segment === ".yarn" &&
          ["cache", "unplugged"].includes(segments[index + 1] ?? "")),
    ) ||
    path === "src/language/generated" ||
    path.startsWith("src/language/generated/") ||
    path === "test/fixtures" ||
    path.startsWith("test/fixtures/")
  );
}
