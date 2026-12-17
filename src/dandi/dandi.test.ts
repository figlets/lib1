import { describe, expect, it } from "vitest";
import { parsePath, fmtBytes, roleLabel } from "./api";
import { assetKind, parseTsv } from "./files";

describe("parsePath", () => {
  it("reads BIDS entities, suffix and compound extensions", () => {
    const p = parsePath("sub-S01/anat/sub-S01_T2w.ome.zarr");
    expect(p).toMatchObject({ dir: "sub-S01/anat", ext: ".ome.zarr", subject: "S01", suffix: "T2w" });
    const q = parsePath("sub-M1/sub-M1_ses-20200101_behavior+ecephys.nwb");
    expect(q).toMatchObject({ subject: "M1", session: "20200101", suffix: "behavior+ecephys", ext: ".nwb" });
    expect(parsePath("sub-A/sub-A_sample-B_stain-C_SPIM.ome.zarr").entities).toMatchObject({ sub: "A", sample: "B", stain: "C" });
    expect(parsePath("sub-X/anat/sub-X_T1w.nii.gz").ext).toBe(".nii.gz");
  });
  it("takes subject and session from folder names", () => {
    expect(parsePath("sub-7/ses-2/data.nwb")).toMatchObject({ subject: "7", session: "2" });
  });
});

describe("helpers", () => {
  it("formats bytes and roles", () => {
    expect(fmtBytes(6062796956)).toBe("6.1 GB");
    expect(fmtBytes(770)).toBe("770 B");
    expect(roleLabel("dcite:ContactPerson")).toBe("Contact person");
  });
  it("parses TSV with n/a", () => {
    expect(parseTsv("participant_id\tage\tsex\nsub-S01\t65\tn/a\n")).toEqual({ columns: ["participant_id", "age", "sex"], rows: [["sub-S01", "65", ""]] });
  });
  it("classifies files", () => {
    expect(assetKind("sub-S01/anat/sub-S01_T2w.ome.zarr")).toBe("ome-zarr");
    expect(assetKind("sub-S01/anat/sub-S01_T2w.nii.gz")).toBe("nifti");
    expect(assetKind("x/y_VideoLeftCamera.mp4")).toBe("video");
    expect(assetKind("README.md")).toBe("text");
    expect(assetKind("CHANGES")).toBe("text");
    expect(assetKind("participants.tsv")).toBe("tsv");
    expect(assetKind("a/b.nwb")).toBe("nwb");
  });
});
