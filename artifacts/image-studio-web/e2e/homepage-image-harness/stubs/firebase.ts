const photoFixtures = [
  {
    id: "portfolio-landscape",
    photoUrl: "/images/image-experience/abbraccio-sposa-reportage-matrimonio-1024.webp",
    galleryName: "Portfolio landscape",
    jobType: "matrimonio",
    featured: true,
    sortOrder: 1,
  },
  {
    id: "portfolio-portrait",
    photoUrl: "/images/print-service/printed-memories-table.jpg",
    galleryName: "Portfolio portrait",
    jobType: "matrimonio",
    featured: true,
    sortOrder: 2,
  },
  {
    id: "portfolio-missing",
    photoUrl: "/e2e/missing-portfolio-photo.jpg",
    galleryName: "Portfolio unavailable",
    jobType: "matrimonio",
    featured: true,
    sortOrder: 3,
  },
  ...["matrimonio", "matrimonio", "matrimonio"].map((jobType, index) => ({
    id: `portfolio-extra-${index}`,
    photoUrl: "/images/image-experience/festa-ricevimento-matrimonio-1024.webp",
    galleryName: `Portfolio extra ${index + 1}`,
    jobType,
    featured: true,
    sortOrder: index + 4,
  })),
];

const slideshowFixtures = [
  {
    id: "landscape",
    url: "/images/image-experience/coppia-configura-servizio-matrimonio-1024.webp",
    alt: "Slideshow landscape",
    position: 0,
    jobType: "matrimonio",
    active: true,
  },
  {
    id: "portrait",
    url: "/images/print-service/printed-memories-table.jpg",
    alt: "Slideshow portrait",
    position: 1,
    jobType: "matrimonio",
    active: true,
  },
];

export const db = {};

export function collection(_db: unknown, name: string) {
  return { name };
}

export function query(collectionRef: { name: string }, ...constraints: unknown[]) {
  return { collection: collectionRef, constraints };
}

export function where(...args: unknown[]) {
  return { kind: "where", args };
}

export function orderBy(...args: unknown[]) {
  return { kind: "orderBy", args };
}

export function limit(...args: unknown[]) {
  return { kind: "limit", args };
}

export async function getDocs(queryRef: {
  collection: { name: string };
}) {
  const records =
    queryRef.collection.name === "slideshow"
      ? slideshowFixtures
      : queryRef.collection.name === "portfolioSelections"
        ? photoFixtures
        : [];
  const docs = records.map((record) => ({
    id: record.id,
    data: () => record,
  }));

  return {
    docs,
    empty: docs.length === 0,
    forEach(callback: (doc: (typeof docs)[number]) => void) {
      docs.forEach(callback);
    },
  };
}
