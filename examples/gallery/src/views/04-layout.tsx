// Layout primitives: Panel, SplitPane (drag the gutters; sizes remembered with storageKey), Tabs,
// Card, InfoButton (a pinned info tip with rows, a note and actions) and hover tips from `title`.
// They are plain React: mix them with your own components freely.
import { Panel, SplitPane, Tabs, Card, InfoButton } from "@figlets/lib1/layout";

export const meta = { title: "Panels, splits and tabs", pkg: "layout", blurb: "Drag the gutters between panels (sizes are remembered), switch tabs, open the ? info, and hover the buttons for their tips." };

export default function LayoutView() {
  return (
    <SplitPane direction="row" sizes={[0.35, 0.65]} storageKey="gallery-layout-a">
      <Panel title="Left panel" actions={<InfoButton info={{ title: "Info tips", rows: [["what", "a pinned tooltip"], ["opens", "on click"]], note: "TipContent: a title, label/value rows, a note, a colour, and action buttons.", actions: [{ label: "An action", run: () => alert("Action run") }] }} />}>
        <p className="g-note">A <code>Panel</code> has a title, an actions slot (here an <code>InfoButton</code>), and a body that scrolls.</p>
        <Card><b>Card</b><div className="g-note">for headers and overlays</div></Card>
        <p><button title="Hover tips come from the title attribute (styled by useDomTips)">Hover me</button> <button data-tip="…or from data-tip">And me</button></p>
      </Panel>
      <SplitPane direction="column" sizes={[0.5, 0.5]} storageKey="gallery-layout-b">
        <Panel title="Top right" flush>
          <Tabs tabs={[
            { id: "one", label: "First tab", content: <p className="g-note" style={{ padding: 10 }}>Tabs keep only the chosen one mounted.</p> },
            { id: "two", label: "Second tab", content: <p className="g-note" style={{ padding: 10 }}>Content can be any React.</p> },
            { id: "three", label: "Third", content: <p className="g-note" style={{ padding: 10 }}>Third.</p> },
          ]} />
        </Panel>
        <Panel title="Bottom right">
          <p className="g-note">Nest <code>SplitPane</code>s for any arrangement. Each child is one pane; <code>sizes</code> are fractions.</p>
        </Panel>
      </SplitPane>
    </SplitPane>
  );
}
