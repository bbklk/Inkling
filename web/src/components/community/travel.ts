/** The name a held card's signature travels under, from one place to the next. */
export const travelName = (id: string) => `com-hold-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
