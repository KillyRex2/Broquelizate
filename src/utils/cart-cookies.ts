// src/utils/cart-cookies.ts
import type { CartItem } from "@/interfaces";
import Cookies from 'js-cookie';
import { CART_COOKIE_DAYS } from './cart-lifetime';
import { updateCartStore, clearCartStore } from '@/store';

export class CartCookiesClient {
    static getCart(): CartItem[] {
        // Una cookie 'cart' vacía ("") o dañada hacía tronar JSON.parse: no se
        // podía añadir al carrito y el contador del menú se desmontaba. El
        // `?? '[]'` solo cubría "no existe", no "vacía". Con una cookie válida
        // el resultado es el mismo de antes.
        const raw = Cookies.get('cart');
        if (!raw) return [];
        try {
            const cart = JSON.parse(raw);
            return Array.isArray(cart) ? cart : [];
        } catch {
            return [];
        }
    }

    static addItem(cartItem: CartItem): CartItem[] {
        const cart = this.getCart();
        
        // Buscar por productId y también por variantId/combinationId si existen
        const existingIndex = cart.findIndex(item => 
            item.productId === cartItem.productId && 
            item.variantId === cartItem.variantId &&
            item.combinationId === cartItem.combinationId
        );
        
        if (existingIndex > -1) {
            // Si existe el mismo producto con la misma variante, actualizar cantidad
            cart[existingIndex].quantity = cartItem.quantity;
            cart[existingIndex].engraving = cartItem.engraving; 
            // La personalización también se reemplaza por la última elegida
            // (si no, el número de piezas y su precio quedaban con el valor viejo)
            cart[existingIndex].customizationValues = cartItem.customizationValues;
        } else {
            // Si no existe o es una variante diferente, agregar como nuevo item
            cart.push(cartItem);
        }

        this.setCart(cart);
        updateCartStore();
        return cart;
    }

    static removeItem(productId: string, variantId?: string, combinationId?: string): CartItem[] {
        const cart = this.getCart();
        
        // Filtrar considerando variantes
        const updatedCart = cart.filter(item => {
            if (variantId || combinationId) {
                // Si se especifica variante, comparar todo
                return !(
                    item.productId === productId && 
                    item.variantId === variantId && 
                    item.combinationId === combinationId
                );
            } else {
                // Si no hay variante, solo remover items sin variante del mismo producto
                return !(
                    item.productId === productId && 
                    !item.variantId && 
                    !item.combinationId
                );
            }
        });
        
        this.setCart(updatedCart);
        updateCartStore();
        return updatedCart;
    }

    static updateItemQuantity(
        productId: string, 
        quantity: number, 
        variantId?: string, 
        combinationId?: string
    ): CartItem[] {
        const validQuantity = Math.max(1, Math.min(99, quantity));
        
        if (validQuantity <= 0) {
            return this.removeItem(productId, variantId, combinationId);
        }
        
        const cart = this.getCart();
        
        // Buscar el item específico considerando variantes
        const item = cart.find(item => 
            item.productId === productId && 
            item.variantId === variantId && 
            item.combinationId === combinationId
        );
        
        if (item) {
            item.quantity = validQuantity;
            this.setCart(cart);
            updateCartStore();
        }
        
        return cart;
    }

    static incrementQuantity(
        productId: string, 
        amount: number = 1,
        variantId?: string,
        combinationId?: string
    ): CartItem[] {
        const cart = this.getCart();
        
        const item = cart.find(item => 
            item.productId === productId && 
            item.variantId === variantId && 
            item.combinationId === combinationId
        );
        
        if (item) {
            item.quantity += amount;
            if (item.quantity <= 0) {
                return this.removeItem(productId, variantId, combinationId);
            }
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

    static getItemQuantity(
        productId: string,
        variantId?: string,
        combinationId?: string
    ): number {
        const cart = this.getCart();
        
        const item = cart.find(item => 
            item.productId === productId && 
            item.variantId === variantId && 
            item.combinationId === combinationId
        );
        
        return item ? item.quantity : 0;
    }

    static getTotalItems(): number {
        const cart = this.getCart();
        return cart.reduce((total, item) => total + item.quantity, 0);
    }

    static getTotalPrice(products: {
        id: string, 
        price: number,
        variantId?: string,
        combinationId?: string,
        variantPrice?: number
    }[] = []): number {
        const cart = this.getCart();
        
        return cart.reduce((total, cartItem) => {
            // Buscar el producto correspondiente
            const product = products.find(p => 
                p.id === cartItem.productId &&
                p.variantId === cartItem.variantId &&
                p.combinationId === cartItem.combinationId
            );
            
            if (product) {
                // Usar precio con variante si existe, sino precio base
                const price = product.variantPrice ?? product.price;
                return total + (price * cartItem.quantity);
            }
            
            return total;
        }, 0);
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
     */
    private static setCart(cart: CartItem[]): void {
        const isProduction = window.location.protocol === 'https:';
        Cookies.set('cart', JSON.stringify(cart), {
            expires: CART_COOKIE_DAYS,
            sameSite: 'lax',
            secure: isProduction,
            path: '/'
        });
    }
}