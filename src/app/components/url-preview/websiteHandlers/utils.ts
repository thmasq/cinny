import React from 'react';
import {
  WebsiteHandler,
  CreateHandlerOptions,
  WebsiteHandlerError,
  HandlerComponentProps,
  RichPost,
} from './types';

/**
 * Creates a website handler with built-in error handling and validation
 */
export function createWebsiteHandler(options: CreateHandlerOptions): WebsiteHandler {
  const { name, patterns, component, shouldReplace = false, priority = 0, config = {} } = options;

  // Validate options
  if (!name || typeof name !== 'string') {
    throw new Error('Handler name must be a non-empty string');
  }

  if (!patterns) {
    throw new Error('Handler patterns must be provided');
  }

  if (!component) {
    throw new Error('Handler component must be provided');
  }

  // Create test function from patterns
  const testFunction = Array.isArray(patterns)
    ? (url: string) => patterns.some((pattern) => pattern.test(url))
    : patterns;

  return {
    name,
    priority,
    config: {
      enabled: true,
      timeout: 5000,
      maxRetries: 3,
      ...config,
    },
    test: (url: string) => {
      try {
        if (!config.enabled) return false;
        return testFunction(url);
      } catch (error) {
        throw new WebsiteHandlerError(
          `Test function failed for handler "${name}"`,
          name,
          url,
          error
        );
      }
    },
    handle: (url: string) => {
      try {
        if (!config.enabled) return null;

        return {
          type: shouldReplace ? 'embed' : 'enhanced-preview',
          component,
          shouldReplace,
          priority,
          metadata: {
            handlerName: name,
            url,
          },
        };
      } catch (error) {
        throw new WebsiteHandlerError(
          `Handle function failed for handler "${name}"`,
          name,
          url,
          error
        );
      }
    },
  };
}

/**
 * Creates an error boundary wrapper for handler components
 */
export function withErrorBoundary<P extends HandlerComponentProps>(
  Component: React.ComponentType<P>,
  handlerName: string
): React.ComponentType<P> {
  return class ErrorBoundaryWrapper extends React.Component<
    P,
    { hasError: boolean; error?: Error }
  > {
    constructor(props: P) {
      super(props);
      this.state = { hasError: false };
    }

    static getDerivedStateFromError(error: Error): { hasError: boolean; error: Error } {
      return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
      console.error(`Website handler "${handlerName}" component error:`, error, errorInfo);
    }

    render() {
      if (this.state.hasError) {
        return React.createElement(
          'div',
          {
            style: {
              padding: '1rem',
              border: '1px solid #e5e7eb',
              borderRadius: '0.375rem',
              backgroundColor: '#fef2f2',
              color: '#dc2626',
            },
          },
          `Error loading ${handlerName} preview`
        );
      }

      return React.createElement(Component, this.props);
    }
  };
}

/**
 * Normalizes the configured proxy server into an origin base URL without a
 * trailing slash or legacy `/proxy` suffix.
 */
export function buildProxyBase(proxyServer: string): string {
  const trimmed = proxyServer
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/proxy$/i, '');

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('localhost') || trimmed.startsWith('127.0.0.1')) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

/**
 * Rewrites an `https://` media URL to stream through the Worker `/proxy/` route
 * (supporting HTTP `Range` requests for videos).
 */
export function buildProxiedMediaUrl(
  url: string | null | undefined,
  proxyServer: string | undefined
): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed.startsWith('https://')) return undefined;
  if (!proxyServer) return trimmed;
  return `${buildProxyBase(proxyServer)}/proxy/${trimmed}`;
}

/**
 * Fetches a normalized `RichPost` v1 JSON payload from the Worker `/embed/<provider>/...` route.
 */
export async function fetchRichEmbed(
  providerPath: string,
  proxyServer: string | undefined,
  options: RequestInit & { lang?: string } = {}
): Promise<RichPost> {
  if (!proxyServer) {
    throw new Error('Proxy server is not configured');
  }

  const { lang, ...fetchOptions } = options;
  const cleanPath = providerPath.replace(/^\/+/, '');
  const query = lang ? `?lang=${encodeURIComponent(lang.trim().toLowerCase())}` : '';
  const embedUrl = `${buildProxyBase(proxyServer)}/embed/${cleanPath}${query}`;

  const response = await fetch(embedUrl, {
    ...fetchOptions,
    headers: {
      Accept: 'application/json',
      ...fetchOptions.headers,
    },
  });

  if (!response.ok) {
    let detail = response.statusText;
    try {
      const errBody = await response.json();
      if (typeof errBody?.error === 'string' && errBody.error) {
        detail = errBody.error;
      }
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new Error(`HTTP ${response.status}: ${detail}`);
  }

  const data = (await response.json()) as RichPost;
  if (!data || data.version !== 1) {
    throw new Error('Unexpected embed response format');
  }

  return data;
}

/**
 * Makes a proxied fetch request through the Worker `/proxy/<https://...>` route.
 *
 * @param url - The original URL to fetch through the proxy
 * @param proxyServer - Configured proxy origin/host
 * @param options - Optional fetch options
 * @returns Promise<Response> - The fetch response from the proxied request
 */
export async function fetchProxied(
  url: string,
  proxyServer: string | undefined,
  options: RequestInit = {}
): Promise<Response> {
  if (!proxyServer) {
    throw new Error('Proxy server is not configured');
  }

  try {
    const proxyUrl = `${buildProxyBase(proxyServer)}/proxy/${url}`;
    const response = await fetch(proxyUrl, {
      ...options,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    return response;
  } catch (error) {
    throw new Error(
      `Failed to make proxied request to ${url}: ${
        error instanceof Error ? error.message : 'Unknown error'
      }`
    );
  }
}
