export type UpdateState = {
  status: "disabled" | "idle" | "current" | "checking" | "available" | "downloading" | "downloaded" | "installing" | "error";
  automatic: boolean;
  currentVersion: string;
  version?: string;
  percent?: number;
  error?: "check" | "download" | "install" | "busy";
};

export type UpdateAction = "status" | "check" | "install" | "enableAutomatic" | "disableAutomatic";
