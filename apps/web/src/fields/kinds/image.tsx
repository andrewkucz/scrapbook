import { Input } from "@scrapbook/ui/components/input";
import { ImageOff } from "lucide-react";
import { useState } from "react";

import { asString, RawValue } from "../shared";
import type { FieldKindUi } from "../types";

/** Worth trying to load: an http(s) URL past its scheme, or an inline image. */
const isLoadable = (v: string) => /^(https?:\/\/\S|data:image\/)/.test(v);

/**
 * Tracks whether `src` failed to load. Also catches a failure that happened before React
 * attached `onError` (an SSR'd image that errored before hydration).
 */
function useImageFailed(src: string) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return {
    failed: failedSrc === src,
    onError: () => setFailedSrc(src),
    ref: (img: HTMLImageElement | null) => {
      if (img?.complete && img.naturalWidth === 0 && img.getAttribute("src") === src) {
        setFailedSrc(src);
      }
    },
  };
}

/** Preview under the URL input; hidden while the URL is incomplete or doesn't load. */
function Preview({ src }: { src: string }) {
  const { failed, onError, ref } = useImageFailed(src);
  if (failed) return null;
  return (
    <img
      ref={ref}
      src={src}
      alt=""
      decoding="async"
      onError={onError}
      className="bg-muted h-24 w-fit max-w-48 object-contain"
    />
  );
}

/** Fixed-size thumbnail, so rows keep their height while images load or if they fail. */
function Thumbnail({ src }: { src: string }) {
  const { failed, onError, ref } = useImageFailed(src);
  if (failed) {
    return (
      <span
        className="bg-muted text-muted-foreground flex size-8 items-center justify-center"
        title={`Couldn't load ${src}`}
      >
        <ImageOff className="size-4" />
      </span>
    );
  }
  return (
    <img
      ref={ref}
      src={src}
      alt=""
      width={32}
      height={32}
      loading="lazy"
      decoding="async"
      onError={onError}
      className="bg-muted block size-8 object-cover"
    />
  );
}

export const image: FieldKindUi<"image"> = {
  defaultOptions: () => ({}),
  sortable: false,
  Widget: ({ id, value, onChange, invalid }) => {
    const v = asString(value);
    return (
      <div className="grid gap-2">
        <Input
          id={id}
          type="url"
          placeholder="https://…/image.jpg"
          value={v}
          aria-invalid={invalid || undefined}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
        />
        {isLoadable(v) && <Preview src={v} />}
      </div>
    );
  },
  Cell: ({ value }) =>
    value == null || value === "" ? null : typeof value === "string" ? (
      <Thumbnail src={value} />
    ) : (
      <RawValue value={value} />
    ),
};
