import type { ArtName } from "@/components/ui/Art";

/**
 * One of the four drawings on the site (redesign Task 9): the plain crop (the tight one on phones), WebP with a
 * PNG fallback, at its own 4:3 size so nothing shifts while it loads. The drawings sit on pure white, so `multiply`
 * drops them onto the ground; inside the ink band (data-theme="dark") site.css inverts them and turns the hue back,
 * which keeps the jade.
 */
export function SiteArt({ name, alt, className, eager = false }: { name: ArtName; alt: string; className?: string; eager?: boolean }) {
  const file = `/art/${name}`;
  return (
    <picture className={className}>
      {/* phones: the tight crop (same 4:3), so the drawing fills its smaller box */}
      <source media="(max-width: 900px)" type="image/webp" srcSet={`${file}-tight.webp`} />
      <source type="image/webp" srcSet={`${file}.webp`} />
      <img
        className="art"
        src={`${file}.png`}
        alt={alt}
        width={960}
        height={720}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : undefined}
        decoding="async"
        draggable={false}
      />
    </picture>
  );
}
