# CLAUDE.md

## 專案基本資料

- AstroPaper、Astro、pnpm
- 語言 zh-TW、時區 Asia/Taipei
- push 到 `master` 會自動部署

## 設計規則

- 只有亮色主題
- 字型：霞鶩文楷
- 主色：石板藍 `#4a6fa5`
- 字級只用 16 / 20 / 24 / 36px，不得小於 16px
- 日期等次要資訊用灰色，而不是縮小字級
- 內容、Header、Footer 寬度為 6xl
- 程式碼區塊與表格的字級不動

## 驗證指令

送出前跑：

```sh
pnpm lint
pnpm format:check
pnpm build
```

## PR 慣例

- commit 與 PR 描述用中文
- 大改動拆成小 PR，單純的工具設定可以併成一個
- bug 修正另開 PR，不夾帶在重構裡
- 程式碼不加註解，靠命名讓人看懂

## 寫文章規範

- 範例程式碼必須能真的跑
- 範例程式碼的變數用完整命名，不用縮寫（例如用 `request`，不用 `req`）
- 草稿 PR 在作者說發布前不 merge（merge 即部署）
