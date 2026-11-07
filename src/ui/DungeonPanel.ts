/**
 * Compact dungeon card (DOM-over-canvas, design/phase6-plan.md §3.5).
 *
 * Hidden everywhere except a run instance. It states the one objective and how
 * to leave, so a courier who walks in does not have to guess whether the run is
 * still live. Purely presentational: the server owns the run's real state.
 */
export class DungeonPanel {
  static instance: DungeonPanel | null = null;

  private readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly objectiveEl: HTMLElement;

  private constructor() {
    const root = document.createElement("aside");
    root.className = "dungeon-panel";
    root.hidden = true;
    root.setAttribute("aria-live", "polite");

    const title = document.createElement("strong");
    title.className = "dungeon-panel__title";
    const objective = document.createElement("span");
    objective.className = "dungeon-panel__objective";

    root.append(title, objective);
    const host = document.getElementById("game-container") ?? document.body;
    host.appendChild(root);

    this.root = root;
    this.titleEl = title;
    this.objectiveEl = objective;
  }

  static ensure(): DungeonPanel {
    DungeonPanel.instance ??= new DungeonPanel();
    return DungeonPanel.instance;
  }

  show(title: string, objective: string): void {
    this.titleEl.textContent = title;
    this.objectiveEl.textContent = objective;
    this.root.hidden = false;
  }

  hide(): void {
    this.root.hidden = true;
  }
}
