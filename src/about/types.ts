/** One section of an "About this experiment" panel. Every field is optional except the heading. */
export type AboutSection = {
  heading: string;
  /** paragraphs */
  text?: string[];
  /** label · value rows */
  rows?: [string, string][];
  /** links, with an optional note after each */
  links?: { label: string; href: string; note?: string }[];
  /** small tags (keywords) */
  tags?: string[];
  /** a list of items, each with an optional coloured mark (e.g. an outcome, or "corrected") and a detail that opens on click */
  items?: { mark?: string; markColor?: string; text: string; detail?: string }[];
  /** a link under the section (e.g. "the full record") */
  more?: { label: string; href: string };
  /** shown in a smaller, dimmer font (e.g. a citation) */
  small?: boolean;
};
export type About = { title: string; subtitle?: string; sections: AboutSection[] };

/** Marks for "Notes about this data": say plainly what was corrected, inferred, assumed or left out. */
export const NOTE = {
  corrected: { mark: "corrected", markColor: "#ffd36b" },
  assumed: { mark: "assumed", markColor: "#ffd36b" },
  inferred: { mark: "inferred", markColor: "#8b97a8" },
  notShown: { mark: "not shown", markColor: "#8b97a8" },
  read: { mark: "read", markColor: "#57e389" },
} as const;
/** A "Notes about this data (as shown here)" section from [kind, text] pairs. */
export const dataNotes = (notes: [keyof typeof NOTE, string][]): AboutSection =>
  ({ heading: "Notes about this data (as shown here)", items: notes.map(([k, text]) => ({ ...NOTE[k], text })) });
