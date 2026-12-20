import type { InkadeClient } from "@inkade/sdk";

export async function verifyAttachment(owner: InkadeClient, baseUrl: string) {
  const upload = (contentBase64: string) => fetch(`${baseUrl}/api/v1/attachments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ filename: "release.bin", mimeType: "application/octet-stream", contentBase64 }),
    signal: AbortSignal.timeout(5_000),
  });
  const bytes = Buffer.from([0, 1, 255, 253]);
  const valid = await upload(bytes.toString("base64"));
  await valid.arrayBuffer();
  const before = await owner.attachments.list();
  const item = before.find((record) => record.filename === "release.bin");
  if (valid.status !== 201 || !item || !bytes.equals(await owner.attachments.download(item.id))) {
    throw new Error("Upload control failed");
  }
  const invalid = await upload("!!!not-base64!!!");
  await invalid.arrayBuffer();
  const after = await owner.attachments.list();
  return {
    control: true,
    checks: {
      attachmentRejected: invalid.status === 400,
      attachmentUnchanged: before.length === after.length && after.some((row) => row.id === item.id),
    },
  };
}
