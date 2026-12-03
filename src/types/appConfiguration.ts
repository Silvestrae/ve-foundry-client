export interface AppConfigurationForm {
  cachePath: string;
  clearCacheOnClose: boolean;
  insecureSsl: boolean;
  externalLinksInDefaultBrowser: boolean;
  notificationTimer: number;
  enableServerStatus: boolean;
  showServerStatusOnline: boolean;
  showFoundryVersion: boolean;
  showWorldName: boolean;
  showGameSystem: boolean;
  showGameVersion: boolean;
  showOnlinePlayers: boolean;
  serverInfosPingRate: number;
  forceFullScreen: boolean;
  shareSessionBetweenWindows: boolean;
  enableChromiumDiagnostics: boolean;
  disableHardwareAcceleration: boolean;
  automaticGraphicsRecovery: boolean;
  forceXWayland: boolean;
  enableDiscordRp: boolean;
}
