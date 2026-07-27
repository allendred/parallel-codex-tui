export function projectArchitectureDraftRequest(): string {
  return [
    "Analyze this Workspace and create its initial LikeC4 Project architecture model.",
    "",
    "Requirements:",
    "- First inspect the current Workspace. Base every architecture claim on source evidence from the repository.",
    "- Identify the real entry points, packages or modules, runtime boundaries, interfaces, storage, and external dependencies.",
    "- Create architecture/system.c4 as a source-controlled project file.",
    "- Model the important systems and components, with named relationships that reflect the implementation and code ownership boundaries.",
    "- Include at least one view index that gives a useful project landscape.",
    "- Keep the model concise enough to maintain alongside the code.",
    "- Run LikeC4 to validate the finished source and fix every parsing or layout error.",
    "- Do not model Parallel Codex, Judge, Actor, Critic, or task orchestration unless they are implemented by this Workspace itself.",
    "",
    "Do not replace application code. Report the model path, views, validation command, and any architecture assumptions."
  ].join("\n");
}
