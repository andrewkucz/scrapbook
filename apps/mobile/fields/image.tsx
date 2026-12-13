import { Image as SymbolImage, RNHostView } from "@expo/ui/swift-ui";
import { foregroundStyle, frame } from "@expo/ui/swift-ui/modifiers";
import { useEffect, useState } from "react";
import { Image, View } from "react-native";

import { useDebounced } from "@/lib/use-debounced";

import { OpenLink, TextInputRow } from "./text-input";
import type { WidgetProps } from "./types";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });

/** The value as a loadable image URL, if it is one. */
export function imageUrl(value: unknown): string | undefined {
  return typeof value === "string" && /^https?:\/\/\S+$/i.test(value.trim())
    ? value.trim()
    : undefined;
}

/** Image fields hold a URL for now; a preview shows under the input once it loads. */
export function ImageWidget({ field, value, onChange }: WidgetProps<"image">) {
  const url = useDebounced(imageUrl(value), 400);
  return (
    <>
      <TextInputRow
        field={field}
        value={value}
        keyboard="url"
        placeholder={field.required ? "Required" : "Image URL"}
        onChangeText={(text) => onChange(text.trim() === "" ? null : text.trim())}
        trailing={<OpenLink url={imageUrl(value)} />}
      />
      {url ? <ImagePreview key={url} url={url} /> : null}
    </>
  );
}

/**
 * A form row showing the image at its own aspect ratio (within limits). It appears only once
 * the image has loaded, so a bad or half-typed URL shows nothing.
 */
function ImagePreview({ url }: { url: string }) {
  const [ratio, setRatio] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    Image.getSize(
      url,
      (width, height) => {
        if (live && width > 0 && height > 0) setRatio(width / height);
      },
      () => {
        if (live) setRatio(null);
      },
    );
    return () => {
      live = false;
    };
  }, [url]);

  if (ratio === null) return null;
  return (
    <RNHostView matchContents={{ vertical: true }}>
      <View pointerEvents="none" style={{ paddingVertical: 4 }}>
        <Image
          source={{ uri: url }}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          style={{
            width: "100%",
            aspectRatio: Math.min(Math.max(ratio, 0.75), 3),
            maxHeight: 280,
            borderRadius: 8,
          }}
          onError={() => setRatio(null)}
        />
      </View>
    </RNHostView>
  );
}

/** A square thumbnail for list rows; a placeholder symbol if the image fails to load. */
export function ImageThumbnail({ url, size }: { url: string; size: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <SymbolImage
        systemName="photo"
        size={size * 0.5}
        modifiers={[secondary, frame({ width: size, height: size })]}
      />
    );
  }
  return (
    <RNHostView matchContents>
      <View pointerEvents="none" style={{ width: size, height: size }}>
        <Image
          source={{ uri: url }}
          resizeMode="cover"
          accessibilityIgnoresInvertColors
          style={{ width: size, height: size, borderRadius: 6, backgroundColor: "#8881" }}
          onError={() => setFailed(true)}
        />
      </View>
    </RNHostView>
  );
}
