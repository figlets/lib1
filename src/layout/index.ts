// @figlets/lib1/layout: theme and layout primitives (panels, split panes, tabs, a stage with overlays and a
// dock, cards), info and settings buttons, a loading list, and "Show more" opt-in elements. Importing
// this package loads theme.css; put class="fg-root" on the app's root for the base look.
import "./theme.css";
export { Panel, SplitPane, Tabs, StageWithOverlays, Card, InfoButton, SettingsButton, LoadingList, useDomTips, useResources } from "./components";
export { ShowMore, createElements, useElement, setElement, type Elements, type ElementItem, type QuickToggle } from "./show-more";
export { tooltip, bindDomTips, renderTip, type TipContent, type TipAction } from "./tooltip";
export { settingsPanel } from "./settings-panel";
export { BatchView, useBatch, useKeepAwake, batchCsv, saveText, JOB_COLORS } from "./batch-view";
