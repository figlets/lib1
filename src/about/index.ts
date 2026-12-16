// @figlets/lib1/about: "About this experiment" panels.
//   <AboutButton about>          a link (and key A) that opens the panel; `about` may be a promise
//   <AboutPanel about open>      the modal itself
//   AboutSection / About         text, rows, links, tags, marked items with details
//   dataNotes([[kind, text]])    "Notes about this data": corrected / assumed / inferred / not shown / read
//   nwbAboutSections(session)    "This session", "The dataset", "Papers and resources", "Cite" (DANDI + NWB metadata)
//   encoreDataset / encoreLink / encoreAboutSections   a link to Encore Science's record for the dataset (nothing copied)
export { type AboutSection, type About, NOTE, dataNotes } from "./types";
export { AboutPanel, AboutButton } from "./about";
export { nwbAboutSections } from "./nwb-about";
export * from "./encore";
