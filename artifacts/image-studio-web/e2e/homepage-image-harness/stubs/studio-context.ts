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
      homepageContent: DEFAULT_HOMEPAGE_CONTENT,
      quoteTheme: { primaryColor: "", secondaryColor: "" },
    },
    loading: false,
    error: null,
  };
}
