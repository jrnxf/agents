import { createCn } from "cn/engine"

import tables from "./cn-tables"

// The tables come from the theme in web/src/index.css, so cn knows its own
// tokens, such as the font size text-ui. With the default tables of cn, a
// theme size reads as a text color: cn keeps text-sm next to it, and a text
// color drops it. The cn plugin in web/vite.config.ts writes the tables again
// when the theme changes.
export const cn = createCn(tables)
