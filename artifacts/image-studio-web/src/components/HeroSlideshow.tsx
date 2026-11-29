import { useState, useEffect, useCallback } from 'react';
import { collection, getDocs, query, orderBy } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { filterActiveSlideshowImages } from '@shared/slideshow-utils';
import { Image as ImageIcon } from 'lucide-react';

interface SlideshowImage {
  id: string;
  url: string;
  alt: string;
  position: number;
  jobType?: string;
  active?: boolean;
}

export default function HeroSlideshow() {
  const [images, setImages] = useState<SlideshowImage[]>([]);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadedImages, setLoadedImages] = useState<Set<number>>(new Set());
  const [failedImages, setFailedImages] = useState<Set<number>>(new Set());
  const [error, setError] = useState(false);

  const preloadImage = useCallback((url: string, index: number) => {
    const img = new Image();
    img.onload = () => {
      setLoadedImages(prev => new Set([...prev, index]));
    };
    img.src = url;
  }, []);

  useEffect(() => {
    async function fetchSlideshowImages() {
      try {
        const slideshowCollection = collection(db, 'slideshow');

        try {
          const slideshowQuery = query(slideshowCollection, orderBy('position'));
          const querySnapshot = await getDocs(slideshowQuery);

          if (!querySnapshot.empty) {
            const fetchedImages: SlideshowImage[] = [];
            querySnapshot.forEach((doc) => {
              const data = doc.data();
              const suppliedAlt = typeof data.alt === "string" ? data.alt.trim() : "";
              const hasUsefulAlt = suppliedAlt && !/^slideshow image$/i.test(suppliedAlt);
              fetchedImages.push({
                id: doc.id,
                url: data.url,
                alt: hasUsefulAlt
                  ? suppliedAlt
                  : imageJobTypeLabel(data.jobType),
                position: data.position || 0,
                jobType: typeof data.jobType === 'string' ? data.jobType : undefined,
                active: data.active !== false,
              });
            });

            const activeImages = filterActiveSlideshowImages(fetchedImages);

            const weddingImages = activeImages.filter(
              (image) => image.jobType?.trim().toLowerCase() === 'matrimonio',
            );
            const nonWeddingImages = activeImages.filter(
              (image) => image.jobType?.trim().toLowerCase() !== 'matrimonio',
            );
            // La priorità è data solo a immagini esplicitamente classificate
            // come matrimonio; le altre restano un fallback sicuro.
            const selectedImages = (
              weddingImages.length > 0
                ? [...weddingImages, ...nonWeddingImages]
                : activeImages
            ).slice(0, 5);

            setImages(selectedImages);
            
            if (selectedImages.length > 1) {
              setTimeout(() => {
                selectedImages.slice(1).forEach((img, idx) => {
                  preloadImage(img.url, idx + 1);
                });
              }, 100);
            }
          }
        } catch (innerError) {
          console.error('Errore caricamento slideshow:', innerError);
          setError(true);
        }

        setLoading(false);
      } catch (error) {
        console.error('Errore inizializzazione slideshow:', error);
        setError(true);
        setLoading(false);
      }
    }

    fetchSlideshowImages();
  }, [preloadImage]);

  useEffect(() => {
    if (images.length <= 1) return;

    const intervalId = setInterval(() => {
      setCurrentImageIndex((prevIndex) => (prevIndex + 1) % images.length);
    }, 5000);

    return () => clearInterval(intervalId);
  }, [images.length]);

  if (loading) {
    return (
      <div className="absolute inset-0 overflow-hidden bg-gradient-to-r from-sage/30 to-mint/30 animate-pulse" />
    );
  }

  if (error || images.length === 0) {
    return (
      <div
        className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-cream/70 text-dark-sage"
        role="img"
        aria-label="Slideshow non disponibile"
      >
        <ImageIcon className="h-8 w-8 opacity-60" aria-hidden="true" />
        <span className="text-sm">Immagini non disponibili</span>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 h-full w-full max-w-full overflow-hidden bg-cream/70 [contain:paint]">
      {images.map((image, index) => (
        <div
          key={image.id}
          aria-hidden={index !== currentImageIndex}
          className={`absolute inset-0 transition-opacity duration-1000 ${
            index === currentImageIndex ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {failedImages.has(index) ? (
            <div
              role="img"
              aria-label={`${image.alt} (immagine non disponibile)`}
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-cream/70 text-dark-sage"
            >
              <ImageIcon className="h-8 w-8 opacity-60" aria-hidden="true" />
              <span className="text-sm">Immagine non disponibile</span>
            </div>
          ) : loadedImages.has(index) ? (
            <img
              src={image.url}
              alt={image.alt}
              className="block h-full w-full max-w-full object-cover object-center"
              loading={index === 0 ? "eager" : "lazy"}
              decoding={index === 0 ? "sync" : "async"}
              onError={() => setFailedImages((prev) => new Set([...prev, index]))}
            />
          ) : (
            <>
              <div className="w-full h-full bg-gradient-to-r from-sage/30 to-mint/30 animate-pulse" />
              <img
                src={image.url}
                alt={image.alt}
                className="absolute inset-0 block h-full w-full max-w-full object-cover object-center"
                loading={index === 0 ? "eager" : "lazy"}
                decoding={index === 0 ? "sync" : "async"}
                onLoad={() => setLoadedImages(prev => new Set([...prev, index]))}
                onError={() => setFailedImages((prev) => new Set([...prev, index]))}
              />
            </>
          )}
          {!failedImages.has(index) && (
            <div className="absolute inset-0 bg-gradient-to-r from-mint/45 to-sage/30 mix-blend-multiply" aria-hidden="true" />
          )}
        </div>
      ))}
    </div>
  );
}

function imageJobTypeLabel(jobType: unknown) {
  const normalizedJobType = typeof jobType === "string" ? jobType.trim() : "";
  if (!normalizedJobType || normalizedJobType.toLowerCase() === "matrimonio") {
    return "Fotografia di matrimonio in evidenza";
  }
  return `Fotografia in evidenza: ${normalizedJobType}`;
}
