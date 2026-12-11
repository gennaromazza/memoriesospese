import { describe, expect, it } from "vitest";
import type { MockupOption } from "@shared/mockup-workflow";
import { makePreviewHtml } from "./QuickMockupPanel";

const option = {
  id: "4f653824-f75e-4c54-988c-8bf1640f50a9",
  name: "Custodia",
  labId: "lab-one",
  labName: "Laboratorio uno",
} as MockupOption;

describe("makePreviewHtml", () => {
  it("embeds exported views once and marks the report as a non-production reference", () => {
    const image = `data:image/png;base64,${"A".repeat(80)}`;
    const html = makePreviewHtml({
      jobId: "job-123",
      option,
      previews: [{ label: "Vista frontale", image }],
      configuration: { material: "tessuto-chiaro" },
    });

    expect(html).toContain("Riferimento visivo — non è un file di produzione");
    expect(html).toContain("Vista frontale");
    expect(html.match(new RegExp(image, "g"))).toHaveLength(1);
    expect(html).not.toContain('"previews"');
  });

  it("escapes configuration text before placing it in the downloadable report", () => {
    const html = makePreviewHtml({
      jobId: "job-123",
      option: { ...option, name: "<script>alert(1)</script>" },
      previews: [],
      configuration: { note: "</pre><script>alert(1)</script>" },
    });

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("\\u003c");
  });
});
