// src/actions/load-products-from-cart.action.ts
import type { CartItem, CartProductItem } from '@/interfaces';
import { defineAction } from 'astro:actions';
import { z } from 'astro:schema';
import { 
  db, 
  eq, 
  inArray, 
  Product, 
  ProductImage 
} from 'astro:db';
import { parseCustomizationFields, getCustomizationExtra } from '@/utils/customization';
import { loadVariantCatalog, requiresVariant, resolveVariant } from '@/utils/variant-selection';

export const loadProductsFromCart = defineAction({
    input: z.any().optional(),
    handler: async(input, {cookies}): Promise<CartProductItem[]> => {
        let cart: CartItem[] = [];
        try {
            const raw = JSON.parse(cookies.get('cart')?.value ?? '[]');
            if (!Array.isArray(raw)) return [];
            // Sanitizar: solo permitir campos esperados con tipos correctos
            cart = raw.filter((item: any) => 
                item && 
                typeof item.productId === 'string' && 
                typeof item.quantity === 'number' && 
                item.quantity > 0 && 
                item.quantity <= 100 &&
                item.productId.length <= 50
            ).slice(0, 50); // Máximo 50 items
        } catch {
            return [];
        }
        
        if (cart.length === 0) return [];
        

        const productIds = [...new Set(cart.map(item => item.productId))];

        // ✅ OBTENER IMÁGENES
        const allImages = await db
            .select()
            .from(ProductImage)
            .where(inArray(ProductImage.productId, productIds));

        // ✅ OBTENER PRODUCTOS
        const dbProducts = await db
            .select()
            .from(Product)
            .where(inArray(Product.id, productIds));

        // Variantes y combinaciones: las resuelve el mismo código que cobra, para
        // que el carrito nunca muestre un precio distinto del que se va a pagar.
        const catalog = await loadVariantCatalog(productIds);

        // ✅ PROCESAR CADA ITEM DEL CARRITO
        const productsWithDetails: CartProductItem[] = cart.map((item): CartProductItem => {
            const dbProduct = dbProducts.find(p => p.id === item.productId);
            if (!dbProduct) {
                throw new Error(`Product with id ${item.productId} not found`);
            }

            const { name, price: basePrice, slug, category, stock: baseStock } = dbProduct;

            // ✅ OBTENER IMÁGENES DE ESTE PRODUCTO
            const productImages = allImages.filter(img => img.productId === item.productId);
            
            // Imagen general: cover image → primera sin variantId → cualquier imagen del producto.
            // El último fallback cubre productos cuyas imágenes están todas ligadas a variantes.
            const coverImageId = (dbProduct as any).coverImageId;
            const coverImage = coverImageId 
                ? productImages.find(img => img.id === coverImageId)
                : null;
            const generalImage = coverImage
                || productImages.find(img => !img.variantId)
                || productImages[0];
            const baseImageUrl = generalImage?.image || 'https://placehold.co/400x400/1a1a1a/eab308?text=Sin+Imagen';

            const elegida = resolveVariant(
                { ...item, variantCombination: item.variantName },
                basePrice,
                catalog
            );
            // Eligió una variante que ya no existe o se desactivó: se muestra sin
            // existencias, y el checkout le pide elegirla de nuevo.
            const yaNoExiste = !elegida && dbProduct.hasVariants && requiresVariant(dbProduct.id, catalog);

            // Foto propia de lo que eligió, si la tiene.
            const variantImageUrl = elegida
                ? productImages.find((img: any) =>
                    (elegida.kind === 'combination' ? img.combinationId : img.variantId) === elegida.id
                  )?.image
                : undefined;

            // Prefijo del sitio: si PUBLIC_URL no está definida en el entorno,
            // usar '' para que la ruta quede como /images/products/... (mismo dominio)
            // en lugar de "undefined/images/products/..." (404).
            const publicUrl = import.meta.env.PUBLIC_URL ?? '';

            // ✅ FORMATEAR URL DE IMAGEN GENERAL
            const formattedBaseImage = baseImageUrl.startsWith('http')
                ? baseImageUrl
                : `${publicUrl}/images/products/${baseImageUrl}`;

            // ✅ FORMATEAR URL DE IMAGEN DE VARIANTE (si existe)
            const formattedVariantImage = variantImageUrl 
                ? (variantImageUrl.startsWith('http')
                    ? variantImageUrl
                    : `${publicUrl}/images/products/${variantImageUrl}`)
                : undefined;

            const variantPrice = elegida?.unitPrice;
            const variantStock = elegida ? elegida.stock : yaNoExiste ? 0 : baseStock;
            const variantSku = elegida?.sku ?? undefined;
            const variantCombination = elegida?.label
                ?? (yaNoExiste ? `${item.variantName ?? 'Opción'} (ya no disponible)` : item.variantName);

            // Costo extra por personalización (número de piezas/dijes), igual
            // que lo cobra el servidor en el checkout. Si el valor no es válido
            // aquí no se suma nada; el checkout lo rechaza con su mensaje.
            const { extra } = getCustomizationExtra(
                parseCustomizationFields((dbProduct as any).customizationFields),
                item.customizationValues
            );

            // ✅ RETORNAR OBJETO COMPLETO CON IMAGEN DE VARIANTE
            return {
                productId: item.productId,
                name: name,
                category: category,
                quantity: item.quantity,
                slug: slug,
                
                // ✅ Imagen general (siempre presente)
                image: formattedBaseImage,
                
                // ✅ Imagen de variante (opcional)
                variantImage: formattedVariantImage,
                
                price: basePrice + extra,
                variantPrice: variantPrice !== undefined ? variantPrice + extra : undefined,
                
                variantId: item.variantId,
                combinationId: item.combinationId,
                variantName: item.variantName,
                variantCombination: variantCombination,
                variantSku: variantSku,
                
                stock: variantStock,
                hasVariant: !!(item.combinationId || item.variantId)
            };
        });
        
        return productsWithDetails;
    },
});