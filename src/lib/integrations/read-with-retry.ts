const retryableReadStatuses = new Set([408, 502, 503, 504]);

/** Retry only read-only status and configuration requests after a brief failure. */
export async function readWithRetry(url: string, signal: AbortSignal): Promise<Response> {
  const read = () => fetch(url, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  try {
    const response = await read();
    if (!retryableReadStatuses.has(response.status)) return response;
    void response.body?.cancel().catch(() => {});
  } catch (error) {
    if (signal.aborted) throw error;
  }
  await new Promise<void>(resolve => setTimeout(resolve, 750));
  signal.throwIfAborted();
  return read();
}
