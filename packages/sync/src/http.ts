export interface HttpRequestInput {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
}

export interface HttpResponseOutput {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  bytes: Uint8Array;
  text(): string;
  json<T>(): T;
}

export type HttpFetcher = (req: HttpRequestInput) => Promise<HttpResponseOutput>;

export const defaultHttpFetcher: HttpFetcher = async (req) => {
  let body: BodyInit | undefined;
  if (typeof req.body === 'string') {
    body = req.body;
  } else if (req.body instanceof Uint8Array) {
    const copy = new Uint8Array(req.body.byteLength);
    copy.set(req.body);
    body = copy;
  }

  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body,
  });

  const buf = new Uint8Array(await res.arrayBuffer());
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });

  return {
    status: res.status,
    ok: res.ok,
    headers,
    bytes: buf,
    text: () => new TextDecoder().decode(buf),
    json: <T,>() => JSON.parse(new TextDecoder().decode(buf)) as T,
  };
};
