import { join } from "node:path";

/** Where the pictures of the user guide are, from the top of the repository. */
export const pictureFile = (name: string) => join(import.meta.dirname, "..", "..", "docs", "images", name);
