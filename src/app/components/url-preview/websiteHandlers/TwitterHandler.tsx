import React, { useState, useCallback, useEffect, useRef } from 'react';
import { Box, Text, config, color } from 'folds';
import { useClientConfig } from '../../../hooks/useClientConfig';
import { RichPost, RichPostMedia, WebsiteHandler, WebsiteHandlerResult } from './types';
import * as css from '../UrlPreview.css';
import { buildProxiedMediaUrl, fetchRichEmbed } from './utils';

// Twitter/X URL patterns
const TWITTER_PATTERNS = [
  /^https?:\/\/(?:www\.|mobile\.)?(?:twitter\.com|x\.com)\/[^/]+\/status\/\d+/,
];

const extractTweetInfo = (url: string): { username: string; tweetId: string } | null => {
  const match = url.match(
    /^https?:\/\/(?:www\.|mobile\.)?(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/
  );
  if (match) {
    return {
      username: match[1],
      tweetId: match[2],
    };
  }
  return null;
};

const formatLocalTimestamp = (raw: string | null): string | null => {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return raw;
  return new Date(ms).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const statIcon = (label: string): string => {
  switch (label.toUpperCase()) {
    case 'REPLIES':
      return '💬';
    case 'REPOSTS':
    case 'RETWEETS':
      return '🔁';
    case 'LIKES':
      return '❤️';
    case 'VIEWS':
      return '👁️';
    default:
      return '•';
  }
};

interface ImageOverlayProps {
  src: string;
  alt: string;
  onClose: () => void;
}

const ImageOverlay: React.FC<ImageOverlayProps> = ({ src, alt, onClose }) => {
  const [isZoomed, setIsZoomed] = useState(false);
  const [canZoom, setCanZoom] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);

  const handleOverlayClick = useCallback(
    (event: React.MouseEvent) => {
      if (event.target === overlayRef.current) {
        onClose();
      }
    },
    [onClose]
  );

  const handleImageLoad = useCallback(() => {
    const img = imageRef.current;
    if (!img) return;

    const maxConstrainedWidth = window.innerWidth * 0.8;
    const maxConstrainedHeight = window.innerHeight * 0.8;

    const wouldZoomEnlarge =
      img.naturalWidth > maxConstrainedWidth || img.naturalHeight > maxConstrainedHeight;

    setCanZoom(wouldZoomEnlarge);
  }, []);

  const handleImageClick = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      if (canZoom) {
        setIsZoomed((prev) => !prev);
      }
    },
    [canZoom]
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div className={css.ImageOverlay} ref={overlayRef} onClick={handleOverlayClick}>
      <div className={css.ImageOverlayContent}>
        <img
          ref={imageRef}
          className={isZoomed ? css.ImageOverlayImgZoomed : css.ImageOverlayImg}
          src={src}
          alt={alt}
          onLoad={handleImageLoad}
          onClick={handleImageClick}
          style={{
            cursor: canZoom ? 'pointer' : 'default',
          }}
        />
      </div>
    </div>
  );
};

interface TwitterEmbedProps {
  url: string;
  ts: number;
}

const TwitterEmbed: React.FC<TwitterEmbedProps> = ({ url }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [post, setPost] = useState<RichPost | null>(null);
  const [overlayImage, setOverlayImage] = useState<{ src: string; alt: string } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const { proxy } = useClientConfig();

  const handleImageClick = useCallback((src: string, alt: string) => {
    setOverlayImage({ src, alt });
  }, []);

  const handleCloseOverlay = useCallback(() => {
    setOverlayImage(null);
  }, []);

  const handleProfileClick = useCallback(
    (profileUrl: string | null, handle: string | null, event: React.MouseEvent) => {
      event.stopPropagation();
      const target =
        profileUrl && profileUrl.startsWith('https://')
          ? profileUrl
          : handle
          ? `https://x.com/${handle.replace(/^@/, '')}`
          : null;
      if (target) {
        window.open(target, '_blank', 'noopener,noreferrer');
      }
    },
    []
  );

  useEffect(() => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, 10000);

    const fetchTweet = async () => {
      const tweetInfo = extractTweetInfo(url);

      if (!tweetInfo) {
        setError('Invalid Twitter URL');
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        setError(null);

        const data = await fetchRichEmbed(
          `twitter/${encodeURIComponent(tweetInfo.username)}/${tweetInfo.tweetId}`,
          proxy,
          { signal: controller.signal }
        );

        setPost(data);
        setLoading(false);
        clearTimeout(timeoutId);

        if (containerRef.current) {
          const event = new CustomEvent('embedLoaded', { detail: { success: true } });
          containerRef.current.dispatchEvent(event);
        }
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError';
        if (isAbort) {
          setError('Request timed out');
        } else {
          console.error('TwitterEmbed: Error fetching tweet:', err);
          setError(err instanceof Error ? err.message : 'Failed to load tweet');
        }
        setLoading(false);

        if (containerRef.current) {
          const event = new CustomEvent('embedLoaded', { detail: { success: false, error: err } });
          containerRef.current.dispatchEvent(event);
        }
      }
    };

    fetchTweet();

    return () => {
      controller.abort();
      clearTimeout(timeoutId);
    };
  }, [url, proxy]);

  const renderMediaGrid = useCallback(
    (photos: RichPostMedia[], isQuote = false) => {
      if (photos.length === 0) return null;

      const imageStyle = {
        width: '100%',
        height: photos.length === 1 ? 'auto' : '150px',
        maxHeight: photos.length === 1 ? '400px' : '150px',
        objectFit: 'cover' as const,
        cursor: 'pointer',
        transition: 'transform 150ms ease',
        borderRadius: isQuote ? config.radii.R300 : '0',
      };

      const containerStyle = isQuote
        ? {
            marginTop: config.space.S200,
            borderRadius: config.radii.R300,
            overflow: 'hidden',
          }
        : {
            width: '100%',
            marginBottom: config.space.S100,
          };

      if (photos.length === 1) {
        const src = buildProxiedMediaUrl(photos[0].url, proxy);
        if (!src) return null;
        const alt = photos[0].alt || (isQuote ? 'Quote tweet image' : 'Tweet image');
        return (
          <Box style={containerStyle}>
            <img
              src={src}
              alt={alt}
              onClick={() => handleImageClick(src, alt)}
              style={imageStyle}
              onMouseEnter={(e) => {
                e.currentTarget.style.transform = 'scale(1.02)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'scale(1)';
              }}
            />
          </Box>
        );
      }

      const gridStyle = {
        display: 'grid',
        gap: '2px',
        ...(isQuote
          ? {}
          : {
              marginLeft: config.space.S400,
              marginRight: config.space.S400,
            }),
        gridTemplateColumns:
          photos.length === 2
            ? '1fr 1fr'
            : photos.length === 3
            ? '1fr 1fr 1fr'
            : '1fr 1fr',
        gridTemplateRows: photos.length === 4 ? '1fr 1fr' : '1fr',
      };

      return (
        <Box style={containerStyle}>
          <Box style={gridStyle}>
            {photos.map((photo, index) => {
              const src = buildProxiedMediaUrl(photo.url, proxy);
              if (!src) return null;
              const alt =
                photo.alt || `${isQuote ? 'Quote tweet' : 'Tweet'} image ${index + 1}`;
              return (
                <img
                  key={photo.url}
                  src={src}
                  alt={alt}
                  onClick={() => handleImageClick(src, alt)}
                  style={imageStyle}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.transform = 'scale(1.02)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.transform = 'scale(1)';
                  }}
                />
              );
            })}
          </Box>
        </Box>
      );
    },
    [handleImageClick, proxy]
  );

  const renderVideoGrid = useCallback(
    (videos: RichPostMedia[], isQuote = false) => {
      if (videos.length === 0) return null;

      const containerStyle = isQuote
        ? {
            marginTop: config.space.S200,
            borderRadius: config.radii.R300,
            overflow: 'hidden',
          }
        : {
            width: '100%',
            marginBottom: config.space.S300,
          };

      const videoStyle = {
        width: '100%',
        height: 'auto',
        maxHeight: '400px',
        borderRadius: isQuote ? config.radii.R300 : '0',
      };

      return (
        <Box style={containerStyle}>
          {videos.map((video) => {
            const src = buildProxiedMediaUrl(video.url, proxy);
            if (!src) return null;
            const poster = buildProxiedMediaUrl(video.poster_url, proxy);
            const isGif = video.kind === 'gif';
            return (
              <video
                key={video.url}
                src={src}
                controls={!isGif}
                autoPlay={isGif}
                loop={isGif}
                muted={isGif}
                playsInline
                preload="metadata"
                poster={poster}
                style={videoStyle}
              >
                Your browser does not support the video tag.
              </video>
            );
          })}
        </Box>
      );
    },
    [proxy]
  );

  const renderQuoteTweet = (quote: RichPost) => {
    const quoteAvatar = buildProxiedMediaUrl(quote.author?.avatar_url, proxy);
    const quotePhotos = quote.media.filter((m) => m.kind === 'image');
    const quoteVideos = quote.media.filter((m) => m.kind === 'video' || m.kind === 'gif');

    return (
      <Box
        direction="Column"
        style={{
          marginLeft: config.space.S400,
          marginRight: config.space.S400,
          marginBottom: config.space.S300,
          padding: config.space.S300,
          backgroundColor: color.SurfaceVariant.Container,
          borderRadius: config.radii.R300,
          border: `1px solid ${color.SurfaceVariant.ContainerLine}`,
          gap: config.space.S200,
        }}
      >
        {quote.author && (
          <Box direction="Row" alignItems="Center" gap="200">
            {quoteAvatar && (
              <img
                src={quoteAvatar}
                alt={`${quote.author.name} avatar`}
                style={{
                  width: '18px',
                  height: '18px',
                  borderRadius: '50%',
                  flexShrink: 0,
                }}
              />
            )}
            <Box direction="Column">
              <Text
                size="T200"
                style={{
                  fontWeight: 600,
                  lineHeight: '1.2',
                  cursor: 'pointer',
                  textDecoration: 'none',
                  color: color.Primary.Main,
                }}
                onClick={(e) =>
                  handleProfileClick(
                    quote.author?.profile_url ?? null,
                    quote.author?.handle ?? null,
                    e
                  )
                }
                onMouseEnter={(e) => {
                  e.currentTarget.style.textDecoration = 'underline';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.textDecoration = 'none';
                }}
              >
                {quote.author.name}
              </Text>
              {quote.author.handle && (
                <Text size="T200" style={{ color: color.Surface.OnContainer, opacity: 0.6 }}>
                  {quote.author.handle}
                </Text>
              )}
            </Box>
          </Box>
        )}

        {quote.body && (
          <Text
            size="T200"
            style={{
              lineHeight: '1.4',
              whiteSpace: 'pre-wrap',
              wordWrap: 'break-word',
              overflowWrap: 'break-word',
              wordBreak: 'break-word',
              hyphens: 'auto',
              width: '100%',
              minWidth: 0,
            }}
          >
            {quote.body}
          </Text>
        )}

        {renderMediaGrid(quotePhotos, true)}
        {renderVideoGrid(quoteVideos, true)}
      </Box>
    );
  };

  if (loading) {
    return (
      <Box
        ref={containerRef}
        className={css.UrlPreview}
        direction="Column"
        alignItems="Center"
        justifyContent="Center"
        style={{
          borderRadius: config.radii.R300,
          backgroundColor: color.Surface.Container,
          maxWidth: '500px',
          minHeight: '150px',
          padding: config.space.S400,
        }}
        data-embed-container
        data-twitter-embed
      >
        <Box direction="Column" alignItems="Center" gap="300">
          <div
            style={{
              width: '24px',
              height: '24px',
              border: '2px solid transparent',
              borderTop: `2px solid ${color.Primary.Main}`,
              borderRadius: '50%',
              animation: 'spin 1s linear infinite',
            }}
          />
          <Text size="T300" align="Center" style={{ opacity: 0.7 }}>
            Loading tweet...
          </Text>
        </Box>
      </Box>
    );
  }

  if (error || !post) {
    return (
      <Box
        ref={containerRef}
        className={css.UrlPreview}
        direction="Column"
        alignItems="Center"
        justifyContent="Center"
        style={{
          borderRadius: config.radii.R300,
          backgroundColor: color.Surface.Container,
          maxWidth: '500px',
          minHeight: '120px',
          padding: config.space.S400,
        }}
        data-embed-container
        data-twitter-embed
      >
        <Text size="T300" align="Center" style={{ color: color.Critical.Main }}>
          Failed to load tweet
        </Text>
        {error && (
          <Text size="T200" align="Center" style={{ opacity: 0.7, marginTop: config.space.S200 }}>
            {error}
          </Text>
        )}
      </Box>
    );
  }

  const avatarSrc = buildProxiedMediaUrl(post.author?.avatar_url, proxy);
  const photos = post.media.filter((m) => m.kind === 'image');
  const videos = post.media.filter((m) => m.kind === 'video' || m.kind === 'gif');
  const timestamp = formatLocalTimestamp(post.timestamp);

  return (
    <>
      <Box
        ref={containerRef}
        className={css.UrlPreview}
        direction="Column"
        style={{
          borderRadius: config.radii.R300,
          backgroundColor: color.Surface.Container,
          maxWidth: '500px',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          transition: 'all 0.3s ease',
        }}
        data-embed-container
        data-twitter-embed
      >
        {/* Author Header */}
        <Box
          direction="Row"
          alignItems="Center"
          gap="300"
          style={{
            paddingTop: config.space.S400,
            paddingLeft: config.space.S400,
            paddingRight: config.space.S400,
            paddingBottom: config.space.S100,
            width: '100%',
            display: 'flex',
          }}
        >
          {avatarSrc && (
            <img
              src={avatarSrc}
              alt={`${post.author?.name || 'Author'} avatar`}
              style={{
                width: '40px',
                height: '40px',
                borderRadius: '50%',
                marginRight: config.space.S300,
                flexShrink: 0,
              }}
            />
          )}
          <Box direction="Column">
            <Text
              size="T300"
              style={{
                fontWeight: 'bold',
                lineHeight: '1.2',
                cursor: 'pointer',
                textDecoration: 'none',
                color: color.Primary.Main,
              }}
              onClick={(e) =>
                handleProfileClick(
                  post.author?.profile_url ?? null,
                  post.author?.handle ?? null,
                  e
                )
              }
              onMouseEnter={(e) => {
                e.currentTarget.style.textDecoration = 'underline';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.textDecoration = 'none';
              }}
            >
              {post.author?.name || 'Unknown User'}
            </Text>
            {post.author?.handle && (
              <Text size="T200" style={{ color: color.Surface.OnContainer, opacity: 0.7 }}>
                {post.author.handle}
              </Text>
            )}
          </Box>
        </Box>

        {/* Tweet Text */}
        {post.body && (
          <Box
            style={{
              paddingLeft: config.space.S400,
              paddingRight: config.space.S400,
              marginBottom: config.space.S300,
              width: '100%',
              minWidth: 0,
            }}
          >
            <Text
              size="T300"
              style={{
                lineHeight: '1.4',
                whiteSpace: 'pre-wrap',
                wordWrap: 'break-word',
                overflowWrap: 'break-word',
                wordBreak: 'break-word',
                hyphens: 'auto',
                display: 'block',
                width: '100%',
                minWidth: 0,
              }}
            >
              {post.body}
            </Text>
          </Box>
        )}

        {/* Quote Tweet */}
        {post.quote && renderQuoteTweet(post.quote)}

        {/* Media */}
        {renderMediaGrid(photos, false)}
        {renderVideoGrid(videos, false)}

        {/* Stats & Timestamp */}
        {(post.stats.length > 0 || timestamp) && (
          <Box
            direction="Row"
            alignItems="Center"
            gap="400"
            style={{
              paddingTop: config.space.S100,
              paddingLeft: config.space.S400,
              paddingRight: config.space.S400,
              paddingBottom: config.space.S200,
              width: '100%',
              display: 'flex',
              flexWrap: 'wrap',
            }}
          >
            {post.stats.map((stat) => (
              <Text
                key={stat.label}
                size="T200"
                style={{ color: color.Surface.OnContainer }}
                title={stat.label}
              >
                {statIcon(stat.label)} {stat.value}
              </Text>
            ))}
            {timestamp && (
              <Text
                size="T200"
                style={{
                  color: color.Surface.OnContainer,
                  opacity: 0.6,
                  marginLeft: 'auto',
                }}
              >
                {timestamp}
              </Text>
            )}
          </Box>
        )}
      </Box>

      {/* Image Overlay Modal */}
      {overlayImage && (
        <ImageOverlay src={overlayImage.src} alt={overlayImage.alt} onClose={handleCloseOverlay} />
      )}
    </>
  );
};

export const twitterHandler: WebsiteHandler = {
  name: 'Twitter',
  test: (url: string) => {
    try {
      return TWITTER_PATTERNS.some((pattern) => pattern.test(url));
    } catch (error) {
      console.warn('Error testing Twitter URL pattern:', error);
      return false;
    }
  },
  handle: (url: string): WebsiteHandlerResult | null => {
    try {
      const tweetInfo = extractTweetInfo(url);
      if (!tweetInfo) return null;

      return {
        type: 'embed',
        component: TwitterEmbed,
        shouldReplace: true,
        metadata: {
          title: 'Tweet',
          siteName: 'Twitter',
          handlerName: 'Twitter',
        },
      };
    } catch (error) {
      console.warn('Error handling Twitter URL:', url, error);
      return null;
    }
  },
};
