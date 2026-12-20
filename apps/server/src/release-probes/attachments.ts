import { zipSync } from "fflate";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import type { InkadeClient } from "@inkade/sdk";

const INVALID_BASE64_SAMPLES = [
  "!!!not-base64!!!",
  "YR==",
  "data:text/plain,YQ==",
  "foo,YQ==",
] as const;

function buildMinimalPdfBytes(): Uint8Array {
  const stream = "BT\n/F1 12 Tf\n72 720 Td\n(Release PDF Control) Tj\nET\n";
  const objects = [
    "",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Count 1 /Kids [4 0 R] >>\nendobj\n",
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}endstream\nendobj\n`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 1; i < objects.length; i += 1) {
    offsets[i] = Buffer.byteLength(pdf, "utf8");
    pdf += objects[i]!;
  }
  const xref = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i += 1) {
    pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

async function postJson(baseUrl: string, path: string, body: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
  await res.arrayBuffer();
  return res.status;
}

async function countDocuments(baseUrl: string): Promise<number> {
  const res = await fetch(`${baseUrl}/api/v1/documents?limit=500`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (res.status !== 200) throw new Error("Document list failed");
  const json = (await res.json()) as { documents?: readonly unknown[] };
  return (json.documents ?? []).length;
}

async function countPdfAssets(baseUrl: string): Promise<number> {
  const res = await fetch(`${baseUrl}/api/v1/pdf-assets`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (res.status !== 200) throw new Error("PDF asset list failed");
  const json = (await res.json()) as { assets?: readonly unknown[] };
  return (json.assets ?? []).length;
}

export async function verifyAttachment(owner: InkadeClient, baseUrl: string) {
  const bytes = Buffer.from([0, 1, 255, 253]);
  const validStatus = await postJson(baseUrl, "/api/v1/attachments", {
    filename: "release.bin",
    mimeType: "application/octet-stream",
    contentBase64: bytes.toString("base64"),
  });
  const before = await owner.attachments.list();
  const item = before.find((record) => record.filename === "release.bin");
  if (validStatus !== 201 || !item || !bytes.equals(await owner.attachments.download(item.id))) {
    throw new Error("Upload control failed");
  }

  let attachmentRejected = true;
  for (const bad of INVALID_BASE64_SAMPLES) {
    const status = await postJson(baseUrl, "/api/v1/attachments", {
      filename: "bad.bin",
      mimeType: "application/octet-stream",
      contentBase64: bad,
    });
    if (status !== 400) attachmentRejected = false;
  }
  const after = await owner.attachments.list();
  const attachmentUnchanged =
    before.length === after.length && after.some((row) => row.id === item.id);

  // PDF positive control + negative rejection
  const pdfControlStatus = await postJson(baseUrl, "/api/v1/pdf/upload", {
    filename: "release-control.pdf",
    spaceId: DEFAULT_SPACE_IDS.research,
    contentBase64: Buffer.from(buildMinimalPdfBytes()).toString("base64"),
  });
  if (pdfControlStatus !== 201) throw new Error("PDF upload control failed");
  const pdfBefore = await countPdfAssets(baseUrl);
  const docsBeforePdf = await countDocuments(baseUrl);
  const badPdfStatus = await postJson(baseUrl, "/api/v1/pdf/upload", {
    filename: "release-bad.pdf",
    spaceId: DEFAULT_SPACE_IDS.research,
    contentBase64: "!!!not-base64!!!",
  });
  const pdfRejected =
    badPdfStatus === 400 &&
    (await countPdfAssets(baseUrl)) === pdfBefore &&
    (await countDocuments(baseUrl)) === docsBeforePdf;

  // Import positive control (preview + commit) + negative rejection on both endpoints
  const validZip = zipSync({
    "release-import.md": new TextEncoder().encode("---\ntitle: Release Import Control\nkind: article\n---\n\nbody\n"),
  });
  const validZipB64 = Buffer.from(validZip).toString("base64");
  const previewControlStatus = await postJson(baseUrl, "/api/v1/import/preview", {
    format: "obsidian",
    filename: "control.zip",
    targetSpaceId: DEFAULT_SPACE_IDS.research,
    payloadBase64: validZipB64,
  });
  const commitControlStatus = await postJson(baseUrl, "/api/v1/import/commit", {
    format: "obsidian",
    filename: "control.zip",
    targetSpaceId: DEFAULT_SPACE_IDS.research,
    payloadBase64: validZipB64,
  });
  if (previewControlStatus !== 200 || commitControlStatus !== 201) {
    throw new Error("Import control failed");
  }
  const docsBeforeImport = await countDocuments(baseUrl);
  const badPreviewStatus = await postJson(baseUrl, "/api/v1/import/preview", {
    format: "obsidian",
    filename: "bad.zip",
    targetSpaceId: DEFAULT_SPACE_IDS.research,
    payloadBase64: "!!!not-base64!!!",
  });
  const badCommitStatus = await postJson(baseUrl, "/api/v1/import/commit", {
    format: "obsidian",
    filename: "bad.zip",
    targetSpaceId: DEFAULT_SPACE_IDS.research,
    payloadBase64: "!!!not-base64!!!",
  });
  const importRejected =
    badPreviewStatus === 400 &&
    badCommitStatus === 400 &&
    (await countDocuments(baseUrl)) === docsBeforeImport;

  return {
    control: true,
    checks: {
      attachmentRejected,
      attachmentUnchanged,
      pdfRejected,
      importRejected,
    },
  };
}
