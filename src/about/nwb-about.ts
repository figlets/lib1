// The standard parts of an "About this experiment" panel, from the dataset's DANDI metadata and the
// session's NWB metadata. Apps put their own sections first (what the task is, what the stage shows
// and plays), then these. Text from metadata is shown as plain text.
import type { AboutSection } from "./types";
import { dandisetInfo, type NwbSession } from "../nwb/index";

const RELATION: Record<string, string> = {
  IsDescribedBy: "describes the data", IsPublishedIn: "the publication", IsSupplementTo: "supplement", IsSourceOf: "used to make it",
  IsCitedBy: "cites it", Cites: "cited", IsDerivedFrom: "derived from", IsReferencedBy: "references it", References: "referenced",
};
const fmtSeconds = (s: number) => `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
const isRef = (x: string) => /^(https?:\/\/|doi:|10\.\d{4,}\/)/i.test(x.trim());
const doiUrl = (x: string) => (x.startsWith("http") ? x : x.startsWith("doi:") ? `https://doi.org/${x.slice(4)}` : `https://doi.org/${x}`);

/** "This session", "The dataset", "Papers and resources" and "Cite" sections. */
export async function nwbAboutSections(s: NwbSession): Promise<AboutSection[]> {
  const M = s.meta, info = await dandisetInfo(s.dandiset).catch(() => null);
  const rows: [string, string][] = [
    ["subject", [M.subject && `sub-${M.subject}`, M.species, M.sex && `sex ${M.sex}`, M.age && `age ${M.age}`, M.dob && `born ${M.dob.slice(0, 10)}`, M.weight && `weight ${M.weight}`].filter(Boolean).join(" · ")],
    // as stored: the lab's local time, with its UTC offset
    ["recorded", M.start ? M.start.replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d).*?([+-]\d\d:\d\d|Z)?$/, (_m, d, t, z) => `${d} ${t}${z ? ` (UTC${z === "Z" ? "" : z.replace("-", "−")})` : ""}`) : ""],
    ["length", fmtSeconds(M.duration)],
    ["lab", [M.lab, M.institution].filter(Boolean).join(", ")],
    ["experimenter", M.experimenter],
    ["protocol", M.protocol],
    ["session", M.description && M.description !== M.experimentDescription ? M.description : ""],
    ["file", s.mainAsset.path],
  ];
  const out: AboutSection[] = [{ heading: "This session", rows: rows.filter(([, v]) => v), text: M.experimentDescription ? [M.experimentDescription] : undefined }];
  if (info) {
    out.push({ heading: `The dataset: DANDI:${s.dandiset}`, text: [info.name, ...info.description.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)], tags: info.keywords });
    const links = [
      ...info.related.map((r) => ({ label: r.name, href: r.url, note: RELATION[r.relation] ?? r.relation })),
      // only DOIs and URLs become links (some files store a citation in this field instead)
      ...M.relatedPublications.filter((p) => isRef(p) && !info.related.some((r) => r.url.includes(p.replace(/^doi:/, "")))).map((p) => ({ label: p, href: doiUrl(p), note: "related publication (from the NWB file)" })),
      { label: `DANDI:${s.dandiset} on the DANDI Archive`, href: info.url },
    ];
    out.push({ heading: "Papers and resources", links });
    out.push({ heading: "Cite", text: [info.citation, info.license.length ? `License: ${info.license.map((l) => l.replace(/^spdx:/, "")).join(", ")}` : ""].filter(Boolean), small: true });
  }
  return out;
}
