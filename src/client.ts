const ORIGIN = 'https://api.kinopio.club';
const fields = new Set([
  'id', 'name', 'note', 'url', 'privacy', 'spaceId', 'ownerUserId',
  'createdAt', 'updatedAt', 'editedAt', 'nameUpdatedAt',
  'groups', 'emoji', 'spaces', 'space', 'card', 'cardId', 'todos', 'atDateMentions', 'atUserMentions',
  'isFavorite', 'isHidden', 'isTemplate', 'originSpaceId', 'visits',
  'background', 'backgroundIsGradient', 'backgroundGradient', 'backgroundIsStretch',
  'codeBlockLanguage', 'headerFontId', 'headerFontSize', 'truncateHeight', 'connectorPosition',
  'shouldHideUrlPreviewImage', 'shouldHideUrlPreviewInfo', 'urlIsVisible', 'urlPreviewIsVisible',
  'urlPreviewImage', 'urlPreviewFavicon', 'infoHeight', 'infoWidth',
  'path', 'labelRelativePositionX', 'labelRelativePositionY', 'point1Cardinal', 'point2Cardinal',
  'cards', 'connections', 'boxes', 'lists', 'tags',
  'x', 'y', 'z', 'height', 'width', 'maxWidth', 'resizeWidth',
  'backgroundColor', 'backgroundTint', 'color', 'isTodo', 'isComment', 'isLocked', 'isRemoved',
  'linkToSpaceId', 'linkToCardId', 'startItemId', 'endItemId',
  'directionIsVisible', 'labelIsVisible', 'controlPoint',
  'lines', 'listId', 'listPositionIndex', 'frameId', 'tilt', 'fill', 'resizeHeight',
  'counterIsVisible', 'counterValue', 'urlPreviewUrl', 'urlPreviewTitle', 'urlPreviewDescription',
]);

export class ApiError extends Error {}

// Filter upstream metadata before exposing it to the model. Content is untrusted data.
export function safeResult(value: unknown, apiKey: string): unknown {
  if (typeof value === 'string') {
    return value.split(apiKey).join('[REDACTED]').replace(
      /([?&#](?:apiKey|collaboratorKey|readOnlyKey|key|token)=)[^\s&#)]+/gi,
      '$1[REDACTED]',
    );
  }
  if (Array.isArray(value)) return value.map(item => safeResult(item, apiKey));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => fields.has(key))
      .map(([key, item]) => [key, safeResult(item, apiKey)]));
  }
  return value;
}

interface Dependencies {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export class KinopioClient {
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private queue: Promise<void> = Promise.resolve();
  private nextRequest = 0;
  private cooldownUntil = 0;

  constructor(private readonly apiKey: string, dependencies: Dependencies = {}) {
    this.fetcher = dependencies.fetch ?? fetch;
    this.now = dependencies.now ?? Date.now;
    this.sleep = dependencies.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.timeoutMs = dependencies.timeoutMs ?? 15_000;
  }

  private cooldown() {
    if (this.cooldownUntil > this.now()) {
      throw new ApiError(`Kinopio rate limit reached. Retry in ${Math.ceil((this.cooldownUntil - this.now()) / 1000)} seconds.`);
    }
  }

  // Serializing requests also ensures queued calls observe a preceding 429.
  request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
    const operation = this.queue.then(() => this.perform(method, path, body));
    this.queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async perform(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) {
    if (!/^\/(?:user|space|card|connection|box|list)(?:\/[^?#]*)?$/.test(path)) {
      throw new ApiError('Unsupported Kinopio endpoint.');
    }
    this.cooldown();
    const delay = this.nextRequest - this.now();
    if (delay > 0) await this.sleep(delay);
    this.cooldown();
    this.nextRequest = this.now() + 260;
    try {
      const response = await this.fetcher(`${ORIGIN}${path}`, {
        method,
        headers: { 'App-Authorization': this.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (response.status === 429) {
        const retry = response.headers.get('retry-after');
        const seconds = retry === null ? NaN : Number(retry);
        const retryAt = Number.isFinite(seconds) ? this.now() + seconds * 1000 : Date.parse(retry ?? '');
        this.cooldownUntil = Math.max(this.now() + 30_000, Number.isFinite(retryAt) ? retryAt : 0);
        await response.body?.cancel();
        this.cooldown();
      }
      if (!response.ok) {
        const requiresDelete = method === 'DELETE' && path !== '/card/list';
        await response.body?.cancel();
        const messages: Record<number, string> = {
          401: requiresDelete
            ? 'Kinopio rejected deletion authentication. Check your app API key and ensure it has delete scope.'
            : 'Kinopio authentication failed. Check your app API key.',
          403: requiresDelete
            ? 'Kinopio denied deletion. Use an app API key with delete scope and check resource permissions.'
            : 'Kinopio denied access. Check the app key scope and resource permissions.',
          404: 'Kinopio resource was not found or is inaccessible.',
        };
        throw new ApiError(messages[response.status] ?? `Kinopio request failed (HTTP ${response.status}).`);
      }
      if (response.status === 204) return {};
      return safeResult(await response.json(), this.apiKey);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(method === 'GET'
        ? 'Kinopio request failed or timed out. Try again later.'
        : 'Kinopio write failed or timed out; its outcome may be unknown. Read the affected space before retrying.');
    }
  }
}
