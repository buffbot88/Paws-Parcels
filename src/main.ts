import Phaser from "phaser";
import "./styles/tokens.css";
import "./styles/global.css";
import "./styles/primitives.css";
// HUD v4 world HUD (canvas-relative panels). Must load with the other HUD
// layers so every panel is positioned before its component mounts.
import "./styles/hud.css";
import "./styles/game-ui.css";
import "./styles/home.css";
import { initClientUpdateMonitor } from "./clientUpdate.ts";
import { gameConfig } from "./game/GameConfig.ts";
import { initErrorLogging } from "./game/ErrorLog.ts";
import {
  LoginOverlay,
  signOutWithWarning,
  hasAdminDevAccess,
  readAuthToken,
  type AuthFinishDetail,
  type CharacterListItem,
} from "./ui/LoginOverlay.ts";
import { CharacterDesk } from "./ui/CharacterDesk.ts";
import { CharacterProfilePanel } from "./ui/CharacterProfilePanel.ts";
import { TopBar } from "./ui/TopBar.ts";
import { QuestLogPanel } from "./ui/QuestLogPanel.ts";
import { SettingsPanel } from "./ui/SettingsPanel.ts";
import { KeybindHelp } from "./ui/KeybindHelp.ts";
import { deskStepFor } from "./ui/characterFlow.ts";
import {
  pickCharacter,
  resolveBootTarget,
  writeSelectedCharacterId,
} from "./net/bootTarget.ts";
import { NetworkSystem } from "./systems/NetworkSystem.ts";
import { dialoguePanel } from "./scenes/OverworldScene.ts";
import { loadClientConfig } from "./clientConfig.ts";
import { isMaintenance } from "./config.ts";
import { initGameWindowScale } from "./ui/gameWindow.ts";
import { startSessionRefresh, stopSessionRefresh } from "./net/sessionRefresh.ts";

initErrorLogging();
initClientUpdateMonitor();
// Size the game window to the device before the auth flow (and keep it in
// sync on resize/orientation) so Phaser boots into a correctly scaled canvas.
initGameWindowScale();

type GameWindow = Window & {
  game?: Phaser.Game;
  pawsAccount?: AuthFinishDetail["account"];
  pawsCharacters?: AuthFinishDetail["characters"];
  pawsSelectedCharacterId?: number | null;
};

const win = window as GameWindow;

/** The home page is the public root; the game is the explicit Play entry. */
function showHomeView(): void {
  document.body.classList.add("home-view");
  document.body.classList.remove("game-view");
  const home = document.getElementById("home-page");
  if (home !== null) home.hidden = false;
}

function showGameView(): void {
  document.body.classList.remove("home-view");
  document.body.classList.add("game-view");
  const home = document.getElementById("home-page");
  if (home !== null) home.hidden = true;
}

/** The public root owns direct visits; `/game` is the explicit play surface. */
function isGameRoute(): boolean {
  const path = window.location.pathname.replace(/\/+$/, "");
  return path === "/game";
}

/** One desk + one HUD menu, reused across boot and in-game switch flows. */
const desk = new CharacterDesk();
const profilePanel = new CharacterProfilePanel();
const questLog = new QuestLogPanel();
const settingsPanel = new SettingsPanel();
const keybindHelp = new KeybindHelp(hasAdminDevAccess);
// The top bar is the single account surface: one dropdown holding the courier
// roster and every account action. See src/ui/TopBar.ts.
const topBar = new TopBar({
  onSignOut: () => {
    profilePanel.close();
    stopSessionRefresh();
    void signOutWithWarning().then((signedOut) => {
      if (signedOut) window.location.reload();
      else startSessionRefresh();
    });
  },
  onOpenQuestLog: () => questLog.open(),
  onOpenSettings: () => settingsPanel.open(),
  onOpenHelp: () => keybindHelp.open(),
});
// Register the panel singleton before the game boots: the in-world `I`
// shortcut and the HUD InventoryButton open it through
// `CharacterProfilePanel.instance`, which is only assigned by mount(). Without
// this call those two affordances were silent no-ops in a real browser.
profilePanel.mount();

/** Keep startup failures visible instead of leaving a silent offline canvas. */
function showConnectionDiagnostic(title: string, detail: string): void {
  const container = document.getElementById("game-container");
  if (container === null) return;
  const existing = container.querySelector<HTMLElement>(".connection-diagnostic");
  existing?.remove();
  const panel = document.createElement("div");
  panel.className = "connection-diagnostic";
  panel.setAttribute("role", "alert");
  const heading = document.createElement("strong");
  heading.textContent = title;
  const message = document.createElement("span");
  message.textContent = detail;
  panel.append(heading, message);
  container.appendChild(panel);
}

function wireNetworkSystem(): void {
  NetworkSystem.get().onError = (code, message, requestType) => {
    // Intent rejections (requestType set) are gameplay feedback, not a broken
    // connection — the scary diagnostic panel is reserved for real failures.
    if (requestType !== undefined) return;
    showConnectionDiagnostic("Village connection failed", `${code}: ${message}`);
  };
}

/**
 * Boot the Phaser game once auth + a playable courier are confirmed (exposed
 * on win.game for test introspection). The chosen courier id is persisted so
 * a reload plays the same character.
 */
function startGame(
  detail: AuthFinishDetail,
  characters: CharacterListItem[],
  selectedId: number | null,
): void {
  showGameView();
  win.pawsAccount = detail.account;
  // Renew the session in the background from here on: the stored JWT must
  // never lapse mid-session (see net/sessionRefresh.ts).
  startSessionRefresh();
  topBar.setAccount(detail.account);
  win.pawsCharacters = characters;
  win.pawsSelectedCharacterId = selectedId;
  // Wire the NetworkSystem error handler and mount the player HUD now that the
  // session is authenticated. Both are deferred until this point so they never
  // run before the login flow completes.
  wireNetworkSystem();
  // Resolve one authoritative courier for this boot and persist that exact id
  // before either the socket or Phaser scene reads tab state.
  const resolvedCharacter = pickCharacter(characters, selectedId);
  const resolvedCharacterId = resolvedCharacter?.id ?? null;
  if (resolvedCharacterId !== null) writeSelectedCharacterId(resolvedCharacterId);
  // Begin the authenticated multiplayer session before Phaser initializes any
  // scenes or optional art. This guarantees /api/ws-token is attempted even
  // when a renderer/asset/UI error prevents the overworld from being created.
  const bootTarget = resolveBootTarget(characters, resolvedCharacterId);
  if (resolvedCharacterId !== null) {
    NetworkSystem.get().start(bootTarget.zoneId, resolvedCharacterId);
    // Mount the player status card HUD after start() has set myCharacterId,
    // ensuring the card is populated with the correct character name/level.
    NetworkSystem.get().mountHUD();
  }
  try {
    win.game = new Phaser.Game(gameConfig);
  } catch (error) {
    showConnectionDiagnostic(
      "The forest could not open",
      error instanceof Error ? error.message : String(error),
    );
    console.error("Phaser startup failed", error);
  }
  topBar.setCouriers({
    characters,
    selectedId,
    onSwitch: (id) => playWith(detail, characters, id),
    onCreate: () => openCreateDesk(detail, characters),
    onOpenProfile: () => {
      const activeId = selectedId ?? characters[0]?.id;
      const token = readAuthToken();
      if (activeId !== undefined && token !== null) profilePanel.open(activeId, token);
    },
  });
}

/** Tear down the running game and boot as the given courier. */
function playWith(
  detail: AuthFinishDetail,
  characters: CharacterListItem[],
  selectedId: number,
): void {
  profilePanel.close();
  topBar.closeMenu();
  NetworkSystem.get().shutdown();
  dialoguePanel.close(); // don't carry a stale dialogue into the new session
  win.game?.destroy(true);
  win.game = undefined;
  startGame(detail, characters, selectedId);
}

/** Open the courier-desk creation form from the HUD ("create a courier"). */
function openCreateDesk(
  detail: AuthFinishDetail,
  characters: CharacterListItem[],
): void {
  const token = readAuthToken();
  if (token === null) {
    console.warn("TopBar: no JWT in storage — can't open the creation desk");
    return;
  }
  topBar.closeMenu();
  desk.show(
    { account: detail.account, characters, token },
    (nextCharacters, selectedId) => playWith(detail, nextCharacters, selectedId),
    {
      forceCreate: true,
      // Hand the keyboard back to the running world.
      onCancel: () => document.querySelector<HTMLElement>("#game-container > canvas")?.focus(),
    },
  );
}

/**
 * Show a cozy maintenance screen after successful auth. The player sees
 * their name and a friendly "game server is being set up" message.
 */
function showMaintenance(detail: AuthFinishDetail): void {
  const overlay = document.getElementById("login-overlay");
  if (overlay === null) return;

  // Reuse the login overlay structure but restyle it as a maintenance card.
  overlay.removeAttribute("hidden");
  overlay.classList.add("login-overlay--visible");

  const card = overlay.querySelector(".login-card");
  if (card === null) return;

  // Replace the card contents with the maintenance message.
  card.textContent = "";
  card.classList.add("maintenance-card");

  const leaf = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  leaf.classList.add("login-card__leaf");
  leaf.setAttribute("viewBox", "0 0 64 64");
  leaf.setAttribute("aria-hidden", "true");
  leaf.innerHTML = `<path d="M32 6 C 18 12, 14 22, 14 36 C 14 50, 22 58, 32 58 C 42 58, 50 50, 50 36 C 50 22, 46 12, 32 6 Z M 32 10 L 32 56" stroke="#3a5a3a" stroke-width="1.6" fill="rgba(143, 201, 138, 0.55)" stroke-linecap="round" stroke-linejoin="round"/>`;

  const title = document.createElement("h1");
  title.className = "login-card__title";
  title.textContent = "The forest is resting";

  const greeting = document.createElement("p");
  greeting.className = "login-card__tagline";
  greeting.textContent = `Welcome back, ${detail.account.display_name}.`;

  const status = document.createElement("p");
  status.className = "maintenance-status";
  status.textContent = "The game server is currently under maintenance.";

  const detail2 = document.createElement("p");
  detail2.className = "maintenance-detail";
  detail2.textContent = "Our courier bears are setting up the new forest outpost. Check back soon — deliveries will resume shortly.";

  const actions = document.createElement("div");
  actions.className = "desk-actions";

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "desk-btn desk-btn--primary";
  refreshBtn.textContent = "Try again";
  refreshBtn.addEventListener("click", () => window.location.reload());

  const signOutBtn = document.createElement("button");
  signOutBtn.type = "button";
  signOutBtn.className = "desk-btn desk-btn--text";
  signOutBtn.textContent = "Sign out";
  signOutBtn.addEventListener("click", () => {
    void signOutWithWarning().then((signedOut) => { if (signedOut) window.location.assign("https://www.agpstudios.org/"); });
  });

  actions.append(refreshBtn, signOutBtn);
  card.append(leaf, title, greeting, status, detail2, actions);
}

/**
 * Phase 2/3 auth gate (OIDC redirect pattern): validate the stored JWT, then
 * boot straight into the game or show the courier desk based on character
 * count. Phaser never boots before the player is linked to an Ashat identity
 * and has a character to play as (a character id is required for the ws-token).
 */
async function bootAfterAuth(): Promise<void> {
  // Load runtime config from server_config.json (on the web server).
  // Falls back to Vite build-time defines for local dev.
  await loadClientConfig();

  const overlay = new LoginOverlay();

  try {
    const existing = await overlay.checkExistingSession();
    if (existing !== null) {
      // Maintenance mode — show the maintenance screen instead of booting.
      if (isMaintenance()) {
        topBar.setAccount(existing.account);
        showMaintenance(existing);
        return;
      }
      const serverSelectedId = existing.account.last_played_character_id ?? null;
      const serverCharacter = existing.characters.find((c) => c.id === serverSelectedId);
      const step = deskStepFor(existing.characters.length).step;
      // The account row is authoritative. If the server remembers a valid
      // courier, refresh boots directly into it instead of reopening select.
      if (serverCharacter !== undefined || step === "play") {
        startGame(existing, existing.characters, serverCharacter?.id ?? existing.characters[0]?.id ?? null);
      } else {
        desk.show(existing, (characters, selectedId) =>
          startGame(existing, characters, selectedId),
        );
      }
      return;
    }
  } catch (err) {
    // Network/HTTP failure — fall through to login. The cozy error message
    // surfaces inside the overlay once we show it.
    console.warn("Phase 3 auth check failed; showing login overlay", err);
  }

  if (overlay.lastCheckOutcome === "unsupported") {
    overlay.show({ kind: "error", message: overlay.coordinationErrorMessage ?? "Secure sign-in cannot be coordinated in this browser." });
    return;
  }
  // `/game` is the play surface: keep signed-out visitors on its sign-in card
  // instead of sending them back to the landing page. `auth=1` and
  // `dev-login=1` remain explicit hand-off paths for bookmarks and the e2e
  // harness; they are never used by the public landing-page Play actions.
  const params = new URLSearchParams(window.location.search);
  if (params.get("auth") === "1" || params.get("dev-login") === "1") {
    await overlay.openLogin();
  } else if (!(await overlay.trySilentResume())) {
    // An expired session for a known courier is renewed through ASHAT Hub's own
    // sign-in (see LoginOverlay.trySilentResume) — never a second sign-in prompt
    // while the Hub session is still alive.
    overlay.show();
  }
}

if (window.location.pathname === "/" && new URLSearchParams(window.location.search).get("auth") === "1") {
  window.location.replace("/game?auth=1");
} else if (isGameRoute()) {
  showGameView();
  void bootAfterAuth();
} else {
  showHomeView();
}
