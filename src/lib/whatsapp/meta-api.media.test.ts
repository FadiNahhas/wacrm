import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendMediaMessage, uploadMedia } from "./meta-api";

// Capture the JSON body each helper POSTs to Meta so we can assert the
// exact payload shape per media kind without hitting the network.
interface CapturedBody {
  type?: string;
  image?: Record<string, unknown>;
  video?: Record<string, unknown>;
  document?: Record<string, unknown>;
  audio?: Record<string, unknown>;
}
let captured: CapturedBody | null = null;

function okFetch() {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    captured = init?.body ? (JSON.parse(init.body as string) as CapturedBody) : null;
    return {
      ok: true,
      json: async () => ({ messages: [{ id: "wamid.TEST" }] }),
    } as Response;
  });
}

const BASE = {
  phoneNumberId: "test-phone",
  accessToken: "test-token",
  to: "1234567890",
  link: "https://cdn.example.com/file",
  accountId: "11111111-2222-3333-4444-555555555555",
} as const;

describe("sendMediaMessage — payload shape", () => {
  beforeEach(() => {
    captured = null;
    vi.stubGlobal("fetch", okFetch());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends image with a caption and no filename", async () => {
    await sendMediaMessage({ ...BASE, kind: "image", caption: "hello", filename: "x.png" });
    expect(captured?.type).toBe("image");
    expect(captured?.image).toEqual({ link: BASE.link, caption: "hello" });
    expect(captured?.image?.filename).toBeUndefined();
  });

  it("sends document with both caption and filename", async () => {
    await sendMediaMessage({
      ...BASE,
      kind: "document",
      caption: "invoice",
      filename: "invoice.pdf",
    });
    expect(captured?.type).toBe("document");
    expect(captured?.document).toEqual({
      link: BASE.link,
      caption: "invoice",
      filename: "invoice.pdf",
    });
  });

  it("sends audio with NO caption and NO filename (Meta rejects both)", async () => {
    await sendMediaMessage({
      ...BASE,
      kind: "audio",
      caption: "should be dropped",
      filename: "voice.ogg",
    });
    expect(captured?.type).toBe("audio");
    expect(captured?.audio).toEqual({ link: BASE.link });
  });

  it("sends an uploaded file by its id instead of a link", async () => {
    await sendMediaMessage({ ...BASE, link: undefined, mediaId: "media-1", kind: "image", caption: "hello" });
    expect(captured?.image).toEqual({ id: "media-1", caption: "hello" });
  });

  it("throws when no link is provided", async () => {
    await expect(
      sendMediaMessage({ ...BASE, link: "", kind: "image" }),
    ).rejects.toThrow(/requires a link/);
  });
});

describe("uploadMedia", () => {
  afterEach(() => vi.unstubAllGlobals());

  const args = {
    phoneNumberId: "test-phone",
    accessToken: "test-token",
    bytes: new Blob(["png"], { type: "image/png" }),
    mimeType: "image/png",
    filename: "review.png",
  };

  it("posts the file to the number's media endpoint and returns its id", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ id: "media-1" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await uploadMedia(args)).toBe("media-1");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/test-phone\/media$/);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-token");
    const form = init?.body as FormData;
    expect(form.get("messaging_product")).toBe("whatsapp");
    expect(form.get("type")).toBe("image/png");
    expect((form.get("file") as File).name).toBe("review.png");
  });

  it.each([
    ["Meta refuses", () => Response.json({ error: { message: "bad file" } }, { status: 400 })],
    ["Meta returns no id", () => Response.json({})],
  ])("throws when %s", async (_name, respond) => {
    vi.stubGlobal("fetch", vi.fn(async () => respond()));
    await expect(uploadMedia(args)).rejects.toThrow();
  });
});
