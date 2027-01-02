/** Pages that only the website has. They open in the browser. */
export const WEB_PAGES = [['privacy', 'Privacy Policy'], ['terms', 'Terms of Use'], ['refunds', 'Refunds and Cancellation'], ['contact', 'Contact Us']] as const;

export const webPage = (page: (typeof WEB_PAGES)[number][0]) => `https://www.linkbek.com/${page}`;
