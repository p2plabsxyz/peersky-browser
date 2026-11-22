// Apps with a logo of their own show it in its colors (logo: true); the rest
// are line icons that the page tints.
const builtInP2PApps = [
  { id: "ai-chat", name: "AI Chat", icon: "ai-chat.svg", logo: true, url: "peersky://p2p/ai-chat/" },
  { id: "chat", name: "PeerChat", icon: "peerchat.svg", logo: true, url: "peersky://p2p/peerchat/" },
  { id: "editor", name: "PeerPad", icon: "peerpad.svg", logo: true, url: "peersky://p2p/peerpad/" },
  { id: "p2pmd", name: "P2P Markdown", icon: "p2pmd.svg", logo: true, url: "peersky://p2p/p2pmd/" },
  { id: "music", name: "PeerTunes", icon: "peertunes.svg", logo: true, url: "peersky://p2p/peertunes/" },
  { id: "reader", name: "Social Reader", icon: "people.svg", url: "https://reader.distributed.press/" },
  { id: "upload", name: "Hyperdrive", icon: "hyperdrive.svg", logo: true, url: "peersky://p2p/hyperdrive/" },
  { id: "wiki", name: "Wiki", icon: "wiki.svg", logo: true, url: "peersky://p2p/wiki/" }
];

const unpinnedByDefaultIds = new Set(["reader", "editor", "wiki"]);
const defaultPinnedBuiltInIds = builtInP2PApps
  .filter((a) => !unpinnedByDefaultIds.has(a.id))
  .map((a) => a.id);
const defaultIconUrl = "peersky://static/assets/svg/default-extension-icon.svg";

const normalizeBuiltInApp = (app) => ({
  ...app,
  source: "built-in",
  iconUrl: `peersky://static/assets/svg/${app.icon}`
});

const normalizeUserApp = (app) => {
  if (!app || typeof app !== "object") return null;
  if (typeof app.id !== "string" || !app.id) return null;
  if (typeof app.name !== "string" || !app.name) return null;
  if (typeof app.url !== "string" || !app.url) return null;
  return {
    id: app.id,
    name: app.name,
    url: app.url,
    source: "user",
    iconUrl: typeof app.iconUrl === "string" && app.iconUrl ? app.iconUrl : defaultIconUrl
  };
};

export const getBuiltInApps = () => builtInP2PApps.map(normalizeBuiltInApp);

// The apps that are AI and nothing else, left out of the home page's pins and
// the P2P apps page while AI is off in Settings. Each keeps its pin: on again,
// it is back where it was, unless the person unpinned it.
const AI_APP_IDS = new Set(["ai-chat"]);

// The preload marks PeerSky's own pages with whether AI is on, and tells
// them with a peersky-ai-change event when it changes.
export const isAiOff = () => globalThis.document?.documentElement?.dataset?.peerskyAi === "off";

export const getUserApps = async () => {
  try {
    const result = await window.electronAPI?.p2pApps?.list?.();
    if (!result?.success || !Array.isArray(result.apps)) return [];
    return result.apps.map(normalizeUserApp).filter(Boolean);
  } catch (e) {
    console.warn("Failed to load user P2P apps", e);
    return [];
  }
};

export const getAllApps = async () => {
  const builtIn = getBuiltInApps();
  const userApps = await getUserApps();
  const seen = new Set(builtIn.map((a) => a.id));
  const uniqueUser = userApps.filter((a) => {
    if (seen.has(a.id)) return false;
    seen.add(a.id);
    return true;
  });
  const shown = isAiOff() ? builtIn.filter((a) => !AI_APP_IDS.has(a.id)) : builtIn;
  return [...shown, ...uniqueUser];
};

/**
 * Get pinned app IDs from settings via IPC.
 * @returns {Promise<string[]>} Returns an array of pinned app IDs. Returns all app IDs if none are explicitly pinned.
 */
export const getPinnedApps = async () => {
  try {
    const stored = await window.electronAPI.settings.get('pinnedP2PApps');
    // A stored value of null means the default set, not every app
    if (stored === null || stored === undefined) return defaultPinnedBuiltInIds;
    return stored;
  } catch (e) {
    console.warn("Failed to read pinnedP2PApps from settings", e);
    return defaultPinnedBuiltInIds;
  }
};

export const setPinnedApps = async (pinnedIds) => {
  try {
    await window.electronAPI.settings.set('pinnedP2PApps', pinnedIds);
  } catch (e) {
    console.warn("Failed to write pinnedP2PApps to settings", e);
  }
};

export const isPinned = async (id) => {
  const pinned = await getPinnedApps();
  return pinned.includes(id);
};

export const setPinnedState = async (id, pinned) => {
  let pinnedApps = await getPinnedApps();
  if (pinned) {
    if (!pinnedApps.includes(id)) pinnedApps.push(id);
  } else {
    pinnedApps = pinnedApps.filter(appId => appId !== id);
  }
  await setPinnedApps(pinnedApps);
};

export default builtInP2PApps;
