// Links to Encore Science (https://encorescience.org), which tests papers' published claims on their
// deposited datasets and records what it finds about the data. figlets doesn't copy Encore's
// content: it only checks whether Encore has a record for a dataset, and links to it.
//
//   const rec = await encoreDataset("dandi", "000061");   // null when Encore has no record
//   sections: [...mine, ...encoreAboutSections(rec), ...metadata]      // a short section with the link
//   encoreLink(rec)                                                    // { label, href } for a header
import type { AboutSection } from "./types";

export const ENCORE = "https://encorescience.org";
/**
 * The site's JSON isn't readable from other origins (no CORS header), but the site is published from
 * the registry's gh-pages branch, whose raw files are: read that copy, then the site as a fallback.
 */
const SOURCES = ["https://raw.githubusercontent.com/encorescience/encore-registry/gh-pages", ENCORE];

/** What figlets uses of a registry record: that it exists, and where its page is. */
export type EncoreDataset = {
  dataset: { archive: string; id: string; label: string };
  /** the record's page, relative to encorescience.org */
  page: string;
};

const records = new Map<string, Promise<EncoreDataset | null>>();
/** Encore's record for a dataset (e.g. ("dandi", "000061")), or null if it has none or can't be read. */
export function encoreDataset(archive: string, id: string): Promise<EncoreDataset | null> {
  const key = `${archive}/${id}`;
  let p = records.get(key);
  if (!p) {
    p = (async () => {
      for (const base of SOURCES) {
        const r = await fetch(`${base}/api/datasets/${key}.json`).catch(() => null);
        if (r?.ok) return (await r.json()) as EncoreDataset;
        if (r?.status === 404) return null;   // not in the registry
      }
      return null;
    })();
    records.set(key, p);
  }
  return p;
}

/** The record's page on encorescience.org (null without a record). */
export function encoreLink(rec: EncoreDataset | null): { label: string; href: string } | null {
  return rec?.page ? { label: "Encore Science", href: `${ENCORE}/${rec.page.replace(/^\//, "")}` } : null;
}

/** A short About section pointing to Encore's record for this dataset; empty when there is none. */
export function encoreAboutSections(rec: EncoreDataset | null): AboutSection[] {
  const link = encoreLink(rec);
  if (!link) return [];
  return [{
    heading: "Reproducibility",
    text: ["Encore Science has tested this paper's published claims on this dataset. Its record has the outcomes and what it found about the data."],
    links: [{ label: rec!.dataset?.id ? `DANDI:${rec!.dataset.id} on Encore Science` : "This dataset on Encore Science", href: link.href }],
  }];
}
