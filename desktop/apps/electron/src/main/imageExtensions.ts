export async function openImageExtensionStore(
  platform: NodeJS.Platform,
  extension: unknown,
  open: (url: string) => Promise<void>,
): Promise<void> {
  if (platform !== "win32" || (extension !== "heif" && extension !== "raw")) {
    throw new Error("Unknown Windows image extension.");
  }
  const product = extension === "heif" ? "9PMMSR1CGPWG" : "9NCTDW2W1BH8";
  try {
    await open(`ms-windows-store://pdp/?productid=${product}`);
  } catch {
    await open(`https://apps.microsoft.com/detail/${product}`);
  }
}
