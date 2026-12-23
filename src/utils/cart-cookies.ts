// src/utils/cart-cookies.ts
import type { CartItem } from "@/interfaces";
import Cookies from 'js-cookie';
import { CART_COOKIE_DAYS } from './cart-lifetime';
import {
    CART_MAX_BYTES, CART_MAX_LINES, CART_MAX_QUANTITY,
    cartCookieSize, cartLineId, decodeCart, encodeCart,
} from './cart-codec';
import { updateCartStore, clearCartStore } from '@/store';

/** Lo nuevo no cabe. El carrito se queda como estaba y el mensaje es para la clienta. */
export class CartFullError extends Error {
    constructor() {
        super('Tu carrito está lleno. Termina esta compra y después agrega lo que falta.');
        this.name = 'CartFullError';
    }
}

export class CartCookiesClient {
    static getCart(): CartItem[] {
        return decodeCart(Cookies.get('cart'));
    }

    /**
     * Agrega un producto. Si ya hay uno IGUAL —misma variante y misma
     * personalización— suma la cantidad; si no, es un renglón aparte.
     *
     * @param max Existencias: la suma no pasa de ahí.
     * @throws {CartFullError} si no cabe en la cookie.
     */
    static addItem(nuevo: CartItem, max: number = CART_MAX_QUANTITY): CartItem[] {
        const cart = this.getCart();
        const tope = Math.max(1, Math.min(CART_MAX_QUANTITY, max));
        const lineId = cartLineId(nuevo);
        const existente = cart.find(item => cartLineId(item) === lineId);

        if (existente) {
            existente.quantity = Math.min(tope, existente.quantity + nuevo.quantity);
        } else {
            if (cart.length >= CART_MAX_LINES) throw new CartFullError();
            cart.push({ ...nuevo, quantity: Math.min(tope, nuevo.quantity) });
        }

        this.setCart(cart);
        updateCartStore();
        return cart;
    }

    static removeItem(lineId: string): CartItem[] {
        const cart = this.getCart().filter(item => cartLineId(item) !== lineId);
        this.setCart(cart);
        updateCartStore();
        return cart;
    }

    static updateItemQuantity(lineId: string, quantity: number): CartItem[] {
        const cart = this.getCart();
        const item = cart.find(i => cartLineId(i) === lineId);
        if (item) {
            item.quantity = Math.max(1, Math.min(CART_MAX_QUANTITY, quantity));
            this.setCart(cart);
            updateCartStore();
        }
        return cart;
    }

    static clearCart(): CartItem[] {
        this.setCart([]);
        clearCartStore();
        return [];
    }

    static getTotalItems(): number {
        return this.getCart().reduce((total, item) => total + item.quantity, 0);
    }

    /**
     * Guarda el carrito en la cookie que lee el servidor.
     *
     * OJO con sameSite: estuvo en 'strict' y eso vaciaba el checkout.
     *
     * El checkout se arma EN EL SERVIDOR leyendo esta cookie
     * (CheckoutForm.astro: Astro.cookies.get('cart')). 'strict' significa
     * que el navegador no manda la cookie cuando la navegación viene de
     * otro sitio, y volver de mercadopago.com —por ejemplo al cancelar el
     * pago— es exactamente eso: el servidor no veía carrito y pintaba el
     * checkout vacío. El carrito nunca se perdía; simplemente no viajaba en
     * esa primera petición, y reaparecía en cuanto el cliente navegaba
     * dentro del sitio. Peor aún como experiencia: parecía que la compra se
     * había borrado.
     *
     * 'lax' manda la cookie en navegaciones GET de primer nivel —que es el
     * caso de volver de la pasarela— y la sigue reteniendo en peticiones
     * cruzadas de tipo POST, iframe o fetch. Aquí no hay riesgo: esta
     * cookie no autentica nada, solo lleva ids y cantidades, y además 'lax'
     * es lo que el navegador aplica por defecto cuando no se declara nada.
     *
     * Se mide ANTES de escribir: si no cabe, el navegador la descarta sin decir
     * nada y el producto desaparece del carrito.
     */
    private static setCart(cart: CartItem[]): void {
        const encoded = encodeCart(cart);
        if (cartCookieSize(encoded) > CART_MAX_BYTES) throw new CartFullError();

        const isProduction = window.location.protocol === 'https:';
        Cookies.set('cart', encoded, {
            expires: CART_COOKIE_DAYS,
            sameSite: 'lax',
            secure: isProduction,
            path: '/'
        });
    }
}