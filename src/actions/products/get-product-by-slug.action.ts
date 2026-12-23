import { ActionError, defineAction } from "astro:actions";
import { and, db, eq, Product, ProductImage, ProductVariant, sql } from "astro:db";
import { z } from "astro:schema";
import { isAdminContext } from "../_guard";

// ✅ NUEVO: Definir tipos para las variantes
interface VariantData {
    id: string;
    variantName: string;
    variantValue: string;
    priceAdjustment: number;
    stock: number;
    sku: string | null;
    isDefault: boolean;
    isActive: boolean;
}

interface ImageData {
    id: string;
    productId: string;
    variantId: string | null;
    image: string;
}

export const getProductBySlug = defineAction({
    accept: 'json',
    input: z.string(),
    handler: async(slug, context) => {
        // La usan la ficha publica y el editor del panel. El costo solo viaja
        // si quien llama es admin.
        const verCosto = isAdminContext(context);

        // Obtener producto existente con todos los campos necesarios.
        //
        // El borrado es logico (isDeleted), asi que la fila sigue ahi: sin
        // este filtro, un enlace guardado o un resultado de Google abria la
        // ficha completa de un producto retirado, con su boton de comprar.
        // El NULL cuenta como vigente: es lo que traen los productos de antes
        // de que existiera la columna.
        const [product] = await db
            .select({
                id: Product.id,
                name: Product.name,
                price: Product.price,
                description: Product.description,
                category: Product.category,
                slug: Product.slug,
                type: Product.type,
                stock: Product.stock,
                piercing_name: Product.piercing_name,
                cost: Product.cost,
                hasVariants: Product.hasVariants,
                allowsEngraving: Product.allowsEngraving,
                customizationFields: Product.customizationFields,
                coverImageId: Product.coverImageId,
                user: Product.user
            })
            .from(Product)
            .where(and(
                eq(Product.slug, slug),
                sql`(${Product.isDeleted} = 0 OR ${Product.isDeleted} IS NULL)`
            ))

        if (!product){
            throw new ActionError({ code: 'NOT_FOUND', message: 'Producto no encontrado' });
        }

        // ✅ Obtener TODAS las imágenes del producto (generales + variantes)
        const allImages = await db
            .select()
            .from(ProductImage)
            .where(eq(ProductImage.productId, product.id));

        // ✅ Separar imágenes generales de imágenes de variantes
        const generalImages = allImages.filter(img => !img.variantId);
        const variantImages = allImages.filter(img => img.variantId);

        console.log(`Producto: ${product.name}`);
        console.log(`Imágenes generales: ${generalImages.length}`);
        console.log(`Imágenes de variantes: ${variantImages.length}`);

        // ✅ Si el producto tiene variantes, obtener la información de las variantes
        let variants: VariantData[] = []; // ✅ CORRECCIÓN: Tipo explícito
        if (product.hasVariants) {
            variants = await db
                .select({
                    id: ProductVariant.id,
                    variantName: ProductVariant.variantName,
                    variantValue: ProductVariant.variantValue,
                    priceAdjustment: ProductVariant.priceAdjustment,
                    stock: ProductVariant.stock,
                    sku: ProductVariant.sku,
                    isDefault: ProductVariant.isDefault,
                    isActive: ProductVariant.isActive,
                })
                .from(ProductVariant)
                .where(eq(ProductVariant.productId, product.id));
        }

        return {
            product: {
                ...product,
                cost: verCosto ? product.cost : null,
                hasVariants: product.hasVariants ?? false,
            },
            images: allImages.map(img => ({
                id: img.id,
                productId: img.productId,
                variantId: img.variantId,
                image: img.image
            })),
            // ✅ NUEVO: Imágenes separadas por tipo
            generalImages: generalImages.map(img => ({
                id: img.id,
                productId: img.productId,
                image: img.image
            })),
            variantImages: variantImages.map(img => ({
                id: img.id,
                productId: img.productId,
                variantId: img.variantId,
                image: img.image
            })),
            // ✅ NUEVO: Lista de variantes para el selector
            variants: variants,
        };
    }
})