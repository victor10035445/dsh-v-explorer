/**
 * menu-icons.jsx — 官方 contextMenu.icon keyed slot 的插件菜单图标。
 *
 * 纯本地 SVG（不引入官方 ui-primitives 运行时依赖），key 与
 * context-menu-actions.mjs 的 MENU_ICON_KEYS 一一对应；由 client.jsx 在
 * installContextMenuActions 时按 key 注册。
 */
import { MENU_ICON_KEYS } from "./context-menu-actions.mjs";

function Glyph({ children }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function OpenDirIcon() {
  return (
    <Glyph>
      <path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.6h6c.7 0 1.2.5 1.2 1.2v6c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2v-7.6z" />
    </Glyph>
  );
}

function CopyPathIcon() {
  return (
    <Glyph>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
      <path d="M10.5 5.5V3.7c0-.7-.5-1.2-1.2-1.2H3.7c-.7 0-1.2.5-1.2 1.2v5.6c0 .7.5 1.2 1.2 1.2h1.8" />
    </Glyph>
  );
}

function InsertRefIcon() {
  return (
    <Glyph>
      <path d="M8 3v10M3 8h10" />
    </Glyph>
  );
}

function BrowseIcon() {
  return (
    <Glyph>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5c1.6 1.5 2.4 3.4 2.4 5.5S9.6 12 8 13.5C6.4 12 5.6 10.1 5.6 8S6.4 4 8 2.5z" />
    </Glyph>
  );
}

function LaunchIcon() {
  return (
    <Glyph>
      <path d="M5 3.2l7 4.8-7 4.8V3.2z" />
    </Glyph>
  );
}

function BookmarkIcon() {
  return (
    <Glyph>
      <path d="M4 2.8h8a.8.8 0 0 1 .8.8v10.1L8 10.9l-4.8 2.8V3.6a.8.8 0 0 1 .8-.8z" />
    </Glyph>
  );
}

function RemoveBookmarkIcon() {
  return (
    <Glyph>
      <path d="M4 2.8h8a.8.8 0 0 1 .8.8v10.1L8 10.9l-4.8 2.8V3.6a.8.8 0 0 1 .8-.8z" />
      <path d="M6 7.2l4 0" />
    </Glyph>
  );
}

export const menuIcons = {
  [MENU_ICON_KEYS.openDir]: OpenDirIcon,
  [MENU_ICON_KEYS.copyPath]: CopyPathIcon,
  [MENU_ICON_KEYS.insertRef]: InsertRefIcon,
  [MENU_ICON_KEYS.browse]: BrowseIcon,
  [MENU_ICON_KEYS.launch]: LaunchIcon,
  [MENU_ICON_KEYS.addBookmark]: BookmarkIcon,
  [MENU_ICON_KEYS.removeBookmark]: RemoveBookmarkIcon
};
