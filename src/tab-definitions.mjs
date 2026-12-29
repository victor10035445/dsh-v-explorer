/**
 * tab-definitions.mjs — 右侧栏页型的注册元数据（无 JSX，node 可直接测）。
 * files 页型已让位官方（change yield-files-tab-to-official-tree），只保留
 * bookmarks；icon 组件由调用方传入（glyph 组件留在书签 tab 的 .jsx）。
 */

export const BOOKMARKS_TAB_ID = "dsh-v-explorer/bookmarks";

/** bookmarks 页型定义：guide 顺序 20（官方 files 的 guide entry 排在其前）。 */
export function bookmarksTabDefinition(t, icons) {
  return {
    id: BOOKMARKS_TAB_ID,
    kind: "bookmarks",
    priority: "extension",
    title: () => t("bm.typeLabel"),
    guide: [
      {
        order: 20,
        title: () => t("bm.guideTitle"),
        description: () => t("bm.guideDescription"),
        icon: icons?.bookmark
      }
    ]
  };
}
