/** Leaving the page. By itself, so that the tests can see where the browser would go. */
export const browser = { go: (address: string) => window.location.assign(address) };
