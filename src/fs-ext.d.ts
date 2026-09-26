declare module "fs-ext" {
  export function flock(
    fileDescriptor: number,
    operation: "exnb" | "un",
    callback: (error: NodeJS.ErrnoException | null) => void,
  ): void;
}
