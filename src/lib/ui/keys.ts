/** An input method is still composing the text, so Enter belongs to it and not to the page. Safari reports it only
 *  as key code 229. */
export const composing = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === 229;
