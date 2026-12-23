// src/interfaces/cart-item.ts

import type { CustomizationValue } from "@/utils/customization";

/**
 * Lo que la clienta eligió, tal como viaja en la cookie: qué campo y qué valor.
 * La etiqueta y el tipo los pone el servidor desde el producto.
 */
export type CartCustomizationValue =
    Pick<CustomizationValue, 'fieldId' | 'value'> & Partial<CustomizationValue>;

export interface CartItem {
    productId: string;
    quantity: number;
    
    // Campos opcionales para variantes
    variantId?: string;
    combinationId?: string;
    /** Solo en carritos anteriores a cart-codec, para reconocer la variante. */
    variantName?: string;

    customizationValues?: CartCustomizationValue[];
}

export interface CartProductItem {
    /** Identifica el renglón (ver utils/cart-codec). */
    lineId: string;
    /** Por qué no se puede comprar, en palabras para la clienta. Sin esto, sí se puede. */
    unavailable?: string;

    // Información básica del producto
    productId: string;
    name: string;
    category: string;
    quantity: number;
    slug: string;
    
    // Imagen
    image: string;
    
    // Precios
    price: number;
    variantPrice?: number;
    
    // Información de variantes
    variantId?: string;
    combinationId?: string;
    variantName?: string;
    variantCombination?: string;
    variantSku?: string;
    
    // Stock
    stock: number;
    
    // Flags
    hasVariant: boolean;
    variantImage?: string;

    // ✅ NUEVO: Valores de personalización del cliente
    customizationValues?: CustomizationValue[];

    // ⚠️ DEPRECADO: Mantener durante la transición
    engraving?: {
        id: string;
        imageUrl: string;
        notes: string;
    };
}