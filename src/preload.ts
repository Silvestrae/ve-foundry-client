// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore: no nodejs in preload

import { contextBridge, ipcRenderer, IpcRendererEvent } from "electron";
import type { ImportedLoginRecord } from "./utils/importLoginRecords";

export type ServerBackgroundOptions = {
  gameId?: string | number;
  currentRemoteUrl?: string;
  currentLocalUrl?: string;
  force?: boolean;
};

export type ServerBackgroundData = {
  remoteUrl: string;
  localUrl: string;
  fileName: string;
  updated: boolean;
  cleared?: boolean;
};

export type RememberedGraphicsWorld = {
  worldId: string;
  worldName: string;
};

// type SendChannels = "toMain" | "open-game" | "save-user-data" | "app-version" | "cache-path" | "clear-cache";
// type ReceiveChannels = "fromMain" | "save-user-data" | "app-version" | "cache-path";
// type RequestChannels = "app-version" | "cache-path" | "get-user-data" | "select-path";
// type SendOnChannel = (channel: SendChannels, data?: number | string | SaveUserData) => void;
// type ReceiveOnChannel = ((channel: ReceiveChannels, func: (...args: unknown[]) => void) => void)
// type RequestOnChannel = ((channel: RequestChannels, ...args: unknown[]) => Promise<unknown>)

export type ContextBridgeApi = {
  // send: SendOnChannel;
  // receive: ReceiveOnChannel;
  // request: RequestOnChannel;
  userData: (gameId: string | number) => Promise<GameUserDataDecrypted>;
  appVersion: () => Promise<string>;
  appConfig: () => Promise<AppConfig>;
  localAppConfig: () => Promise<AppConfig>;
  themeConfig: () => Promise<ThemeConfig>;
  localThemeConfig: () => Promise<ThemeConfig>;
  cachePath: () => Promise<string>;
  setCachePath: (cachePath: string) => void;
  returnToServerSelect: () => void;
  saveUserData: (data: SaveUserData) => void;
  hostedCredentials: (
    service: HostedService,
    gameId: GameId,
  ) => Promise<HostedCredentials>;
  saveHostedCredentials: (data: HostedCredentials) => Promise<void>;
  clearHostedProfile: (service: HostedService, gameId: GameId) => Promise<void>;
  saveLoginRecords: (records: Record<string, ImportedLoginRecord>) => void;
  openGame: (
    id: number | string,
    serverName: string,
    autoLogin?: boolean,
  ) => void;
  openHostedGame: (data: HostedGameLaunchData) => Promise<void>;
  prepareWorldGraphics: (gameId: string | number) => Promise<boolean>;
  rememberedGraphicsWorlds: (
    gameId: string | number,
  ) => Promise<RememberedGraphicsWorld[]>;
  forgetWorldGraphics: (
    gameId: string | number,
    worldId: string,
  ) => Promise<boolean>;
  clearCache: () => void;
  saveAppConfig: (data: Partial<AppConfig>) => Promise<void>;
  saveThemeConfig: (data: ThemeConfig) => void;
  showNotification(callback: (message: string) => void): void;
  onShowPrompt: (
    handler: (event: {
      id: number;
      message: string;
      options?: {
        mode: "confirm" | "alert";
        title?: string;
        details?: { label: string; value: string }[];
      };
    }) => void,
  ) => void;
  sendPromptResponse: (id: number, answer: boolean) => void;
  chooseFontFile(): Promise<string | null>;
  chooseFavoriteFile(): Promise<{ path: string; name: string } | null>;
  chooseFavoriteIcon(): Promise<{
    localUrl: string;
    fileName: string;
    name: string;
  } | null>;
  localFileIcon(path: string): Promise<string | null>;
  localPathExists(path: string): Promise<boolean>;
  readFontFile(path: string): Promise<string | null>;
  openUserDataFolder: () => Promise<string>;
  showMenu: () => Promise<string>;
  pingServer: (
    url: string,
    gameId?: GameId,
  ) => Promise<ServerStatusData | null>;
  serverBackground: (
    url: string,
    options?: ServerBackgroundOptions,
  ) => Promise<ServerBackgroundData | null>;
  serverBackgroundLocalUrl: (fileName: string) => Promise<string | null>;
  onRefreshServerBackgrounds: (callback: () => void) => void;
  onRefreshServerInfos: (callback: () => void) => void;
  setFullScreen: (fullscreen: boolean) => void;
  /** ask main “are we full-screen right now?” */
  isFullScreen: () => Promise<boolean>;
  /** subscribe to live full-screen changes */
  onFullScreenChange: (cb: (isFullscreen: boolean) => void) => void;
  platform: NodeJS.Platform;
  versions: NodeJS.ProcessVersions;
  closeWindow: () => void;
  onUpdaterStatus: (
    cb: (
      event: IpcRendererEvent,
      data: { status: string; payload?: any },
    ) => void,
  ) => void;
  /** Manually ask the main process to check for updates */
  checkForUpdates: () => void;
  /** Download the update, then install and restart (after “available”) */
  downloadUpdate: () => void;
  /** Tell the main process to install & restart (after “downloaded”) */
  installUpdate: () => void;
  openExternal: (url: string) => void;
  openDefaultBrowser: (url: string) => void;
  openLocalPath: (path: string) => void;
  showFavoritesPopup: () => void;
};

const exposedApi: ContextBridgeApi = {
  // request(channel: RequestChannels, ...args: unknown[]): Promise<unknown> {
  //     return ipcRenderer.invoke(channel, ...args);
  // },
  // receive(channel: ReceiveChannels, func: (...args: unknown[]) => void) {
  //     // Deliberately strip event as it includes `sender`
  //     ipcRenderer.on(channel, (event, ...args) => func(...args));
  // },
  // send(channel: SendChannels, data?: number | string | SaveUserData) {
  //     ipcRenderer.send(channel, data);
  // },
  userData(gameId: string | number) {
    return ipcRenderer.invoke(
      "get-user-data",
      gameId,
    ) as Promise<GameUserDataDecrypted>;
  },
  appConfig() {
    return ipcRenderer.invoke("app-config") as Promise<AppConfig>;
  },
  localAppConfig() {
    return ipcRenderer.invoke("local-app-config") as Promise<AppConfig>;
  },
  themeConfig() {
    return ipcRenderer.invoke("theme-config") as Promise<ThemeConfig>;
  },
  localThemeConfig() {
    return ipcRenderer.invoke("local-theme-config") as Promise<ThemeConfig>;
  },
  appVersion() {
    return ipcRenderer.invoke("app-version") as Promise<string>;
  },
  cachePath() {
    return ipcRenderer.invoke("cache-path") as Promise<string>;
  },
  returnToServerSelect() {
    ipcRenderer.send("return-select");
  },
  saveUserData(data: SaveUserData) {
    ipcRenderer.send("save-user-data", data);
  },
  hostedCredentials(service: HostedService, gameId: GameId) {
    return ipcRenderer.invoke(
      "get-hosted-credentials",
      service,
      gameId,
    ) as Promise<HostedCredentials>;
  },
  saveHostedCredentials(data: HostedCredentials) {
    return ipcRenderer.invoke("save-hosted-credentials", data) as Promise<void>;
  },
  clearHostedProfile(service: HostedService, gameId: GameId) {
    return ipcRenderer.invoke(
      "clear-hosted-profile",
      service,
      gameId,
    ) as Promise<void>;
  },
  saveLoginRecords(records: Record<string, ImportedLoginRecord>) {
    ipcRenderer.send("save-login-records", records);
  },
  openGame(id: number | string, serverName: string, autoLogin = true) {
    ipcRenderer.send("open-game", id, serverName, autoLogin);
  },
  openHostedGame(data: HostedGameLaunchData) {
    return ipcRenderer.invoke("open-hosted-game", data) as Promise<void>;
  },
  prepareWorldGraphics(gameId: string | number) {
    return ipcRenderer.invoke(
      "prepare-world-graphics",
      gameId,
    ) as Promise<boolean>;
  },
  rememberedGraphicsWorlds(gameId: string | number) {
    return ipcRenderer.invoke("remembered-graphics-worlds", gameId) as Promise<
      RememberedGraphicsWorld[]
    >;
  },
  forgetWorldGraphics(gameId: string | number, worldId: string) {
    return ipcRenderer.invoke(
      "forget-world-graphics",
      gameId,
      worldId,
    ) as Promise<boolean>;
  },
  clearCache() {
    ipcRenderer.send("clear-cache");
  },
  setCachePath(cachePath: string) {
    ipcRenderer.send("cache-path", cachePath);
  },
  saveAppConfig(data: Partial<AppConfig>) {
    return ipcRenderer.invoke("save-app-config", data) as Promise<void>;
  },
  saveThemeConfig(data: ThemeConfig) {
    ipcRenderer.send("save-theme-config", data);
  },
  showNotification(callback: (message: string) => void): void {
    ipcRenderer.on(
      "show-notification",
      (_event: IpcRendererEvent, message: string) => {
        callback(message);
      },
    );
  },
  onShowPrompt: (handler) => {
    ipcRenderer.on(
      "show-prompt",
      (
        _e: IpcRendererEvent,
        event: {
          id: number;
          message: string;
          options?: {
            mode: "confirm" | "alert";
            title?: string;
            details?: { label: string; value: string }[];
          };
        },
      ) => {
        handler(event);
      },
    );
  },
  sendPromptResponse: (id, answer) => {
    ipcRenderer.send(`prompt-response-${id}`, answer);
  },
  chooseFontFile: () =>
    ipcRenderer.invoke("dialog:choose-font") as Promise<string | null>,
  chooseFavoriteFile: () =>
    ipcRenderer.invoke("dialog:choose-favorite-file") as Promise<{
      path: string;
      name: string;
    } | null>,
  chooseFavoriteIcon: () =>
    ipcRenderer.invoke("dialog:choose-favorite-icon") as Promise<{
      localUrl: string;
      fileName: string;
      name: string;
    } | null>,
  localFileIcon: (path: string) =>
    ipcRenderer.invoke("local-file-icon", path) as Promise<string | null>,
  localPathExists: (path: string) =>
    ipcRenderer.invoke("local-path-exists", path) as Promise<boolean>,
  readFontFile: (path: string) =>
    ipcRenderer.invoke("read-font-file", path) as Promise<string | null>,
  openUserDataFolder: () =>
    ipcRenderer.invoke("open-user-data-folder") as Promise<string>,
  showMenu: () => ipcRenderer.invoke("show-menu") as Promise<string>,
  pingServer: (url: string, gameId?: GameId) =>
    ipcRenderer.invoke(
      "ping-server",
      url,
      gameId,
    ) as Promise<ServerStatusData | null>,
  serverBackground: (url: string, options?: ServerBackgroundOptions) =>
    ipcRenderer.invoke(
      "server-background",
      url,
      options,
    ) as Promise<ServerBackgroundData | null>,
  serverBackgroundLocalUrl: (fileName: string) =>
    ipcRenderer.invoke("server-background-local-url", fileName) as Promise<
      string | null
    >,
  onRefreshServerBackgrounds(callback: () => void): void {
    ipcRenderer.on("refresh-server-backgrounds", () => {
      callback();
    });
  },
  onRefreshServerInfos(callback: () => void): void {
    ipcRenderer.on("refresh-server-infos", () => {
      callback();
    });
  },

  platform: process.platform,
  versions: process.versions,

  closeWindow: () => {
    ipcRenderer.send("close-window");
  },
  setFullScreen: (fs) => ipcRenderer.send("set-fullscreen", fs),
  isFullScreen: () => ipcRenderer.invoke("is-fullscreen"),
  onFullScreenChange: (cb) =>
    ipcRenderer.on(
      "fullscreen-changed",
      (_e: IpcRendererEvent, isFs: boolean) => cb(isFs),
    ),
  onUpdaterStatus: (cb) =>
    ipcRenderer.on(
      "update-status",
      (_e: IpcRendererEvent, data: { status: string; payload?: any }) =>
        cb(_e, data),
    ),
  checkForUpdates: () => {
    ipcRenderer.send("check-for-updates");
  },
  downloadUpdate: () => {
    ipcRenderer.send("download-update");
  },
  installUpdate: () => {
    ipcRenderer.send("install-update");
  },
  openExternal: (url: string) => {
    ipcRenderer.send("open-external", url);
  },
  openDefaultBrowser: (url: string) => {
    ipcRenderer.send("open-default-browser", url);
  },
  openLocalPath: (path: string) => {
    ipcRenderer.send("open-local-path", path);
  },
  showFavoritesPopup: () => {
    ipcRenderer.send("show-favorites-popup");
  },
};

contextBridge.exposeInMainWorld("api", exposedApi);

contextBridge.exposeInMainWorld("richPresence", {
  update: (payload: {
    details?: string;
    state?: string;
    largeImageKey?: string;
    largeImageText?: string;
    smallImageKey?: string;
    smallImageText?: string;
  }) => ipcRenderer.send("update-rich-presence", payload),
  enable: () => ipcRenderer.send("enable-discord-rpc"),
});
contextBridge.exposeInMainWorld("dialogApi", {
  chooseFontFile: () => ipcRenderer.invoke("dialog:choose-font"),
  openUserDataFolder: () => ipcRenderer.invoke("open-user-data-folder"),
  showMenu: () => ipcRenderer.invoke("show-menu"),
  pingServer: (url: string) => ipcRenderer.invoke("ping-server", url),
});

contextBridge.exposeInMainWorld("updater", {
  /**
   * Subscribe to status updates:
   *   {status: 'checking'|'available'|... , payload?: any}
   */
  onStatus: (
    cb: (
      event: IpcRendererEvent,
      data: { status: string; payload?: any },
    ) => void,
  ) => {
    ipcRenderer.on("update-status", cb);
  },
  /** Trigger a manual check-for-updates */
  checkForUpdates: () => {
    ipcRenderer.send("check-for-updates");
  },
  /** After “available”, call this to start download */
  downloadUpdate: () => {
    ipcRenderer.send("download-update");
  },
  /** After “downloaded”, call this to install & restart */
  installUpdate: () => {
    ipcRenderer.send("install-update");
  },
});
