declare module "qrcode-terminal" {
  interface QRCodeTerminalOptions {
    small?: boolean;
  }
  function generate(
    input: string | { url: string } | ArrayBuffer | ArrayLike<number>,
    opts?: QRCodeTerminalOptions,
    cb?: (qrcode: string) => void,
  ): void;
  export default { generate };
}
