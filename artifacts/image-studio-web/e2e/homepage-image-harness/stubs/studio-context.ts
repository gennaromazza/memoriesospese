import { DEFAULT_HOMEPAGE_CONTENT } from "@shared/homepage-content";

export function useStudio() {
  return {
    studioSettings: {
      name: "Image Studio",
      address: "",
      phone: "",
      email: "",
      whatsapp: "",
      socialLinks: {},
      storyImageUrl: "/images/print-service/travel-polaroid-prints.jpg",
      homepageContent: DEFAULT_HOMEPAGE_CONTENT,
      quoteTheme: { primaryColor: "", secondaryColor: "" },
    },
    loading: false,
    error: null,
  };
}
