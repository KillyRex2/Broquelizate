// src/store/cart.store.ts
import { atom } from 'nanostores';
import Cookies from 'js-cookie';
import { decodeCart } from '@/utils/cart-codec';

// Este store NO importa CartCookiesClient: cart-cookies.ts ya importa este
// store, y el ciclo (cart-cookies → store → cart-cookies) hacía que, según
// qué módulo cargara primero, `CartCookiesClient` aún no existiera aquí
// ("Cannot access 'CartCookiesClient' before initialization") y la lista de
// productos no se pintaba. Se lee la cookie directamente.
const countCartItems = (): number =>
  decodeCart(Cookies.get('cart')).reduce((total, item) => total + item.quantity, 0);

export const itemsInCart = atom(countCartItems());

export const updateCartStore = () => {
  itemsInCart.set(countCartItems());
};

export const clearCartStore = () => {
  itemsInCart.set(0);
};
