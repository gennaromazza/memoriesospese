import { useState, type CSSProperties } from "react";
import { Image as ImageIcon } from "lucide-react";

interface HomepageImageProps {
  src?: string | null;
  alt: string;
  frameClassName: string;
  imageClassName?: string;
  imageStyle?: CSSProperties;
  loading?: "eager" | "lazy";
  decoding?: "async" | "sync" | "auto";
}

/**
 * A stable, editorial image frame for the public homepage. The source is never
 * cropped or stretched; its frame remains in place while loading or unavailable.
 */
export default function HomepageImage({
  src,
  alt,
  frameClassName,
  imageClassName = "",
  imageStyle,
  loading = "lazy",
  decoding = "async",
}: HomepageImageProps) {
  const [imageState, setImageState] = useState<{
    src?: string | null;
    status: "loading" | "loaded" | "failed";
  }>({ status: "loading" });
  const failed = Boolean(src) && imageState.src === src && imageState.status === "failed";
  const loaded = imageState.src === src && imageState.status === "loaded";

  return (
    <div
      className={`relative overflow-hidden ${frameClassName}`}
      role="img"
      aria-label={alt}
    >
      {src && !failed ? (
        <>
          {!loaded && <div className="absolute inset-0 bg-cream/60" aria-hidden="true" />}
          <img
            src={src}
            alt=""
            className={`absolute inset-0 block h-full w-full object-contain object-center ${imageClassName}`}
            style={imageStyle}
            loading={loading}
            decoding={decoding}
            onLoad={() => setImageState({ src, status: "loaded" })}
            onError={() => setImageState({ src, status: "failed" })}
          />
        </>
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-cream/60 px-4 text-center text-dark-sage">
          <ImageIcon className="h-7 w-7 opacity-60" aria-hidden="true" />
          <span className="text-sm">{src ? "Immagine non disponibile" : "Immagine in arrivo"}</span>
        </div>
      )}
    </div>
  );
}
