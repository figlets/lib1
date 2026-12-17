import { BidsDatasetInfo, Loaded, useAssets } from "@figlets/lib1/dandi";

/** The BIDS dataset description, README and participants table. */
export function BidsPanel() {
  const assets = useAssets();
  return <Loaded state={assets}>{(list) => <BidsDatasetInfo assets={list} show={["description", "readme", "participants", "changes"]} />}</Loaded>;
}
