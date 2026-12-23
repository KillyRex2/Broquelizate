import { confirmAccount, loginUser, logout, registerUser, requestPasswordReset, resetPassword } from "./auth";
import { getProductBySlug } from "./products/get-product-by-slug.action";
import { getInventoryStats, getProductsByPage } from "./products/get-products-by-page.action";
import { loadProductsFromCart } from "./cart/load-products-from-cart.actions";
import { crateUpdateProduct, setProductCoverImage } from "./admin/create-update-product.action";
// Subir y quitar la imagen de grabado lo hace la CLIENTA, sin cuenta, así que
// estas cuatro no pueden vivir entre las del panel: ahí arrastraban assertAdmin
// y devolvían 403 a cualquiera que no fuera la dueña.
import { uploadCustomizationImage, deleteCustomizationImage, uploadEngravingImage, deleteEngravingImage } from "./products/personalizacion.action";
import { deleteProductImage, uploadVariantImage, deleteVariantImage, toggleFeaturedProduct } from "./admin/create-update-product.action";
import { deleteProduct } from "./admin/create-update-product.action";
import { getClientById, updateClient, getAllClients, updateClientBalance } from './admin/update-client.action'
import { getAllProductsWithImages } from "./admin/get-all-products.action";
import { capturePaypalOrder, createPaypalOrder } from "./admin/paypal";
import { confirmNewsletter, subscribeToNewsletter } from "./newsletter/newsletter.action";
import { sendContactForm } from "./contact/contact.action";
import { createBatchVariants, generateVariantCombinations, updateCombinationStock, getGroupedProductVariants, deleteVariant, deleteVariantGroup, updateVariant, getVariantCombination, updateVariantGroup, uploadCombinationImage, deleteCombinationImage } from "./admin/product-variants.action";
import {createShippingLabel, trackShipment, getUserShipments, getShippingRates, updateOrderStatus, updateOrderShippingAddress, updateShippingAddress, getUserProfile, updateUserProfile, getUserProfileByEmail} from './envia/envia.action';
import { getSalesStats } from "./admin/get-sales-stats.action";
import { getAllUsers, updateUserRole } from "./admin/get-all-users";
import { getAdminNotifications } from "./admin/notifications.action";
import { createCollection, updateCollection, toggleCollection, deleteCollection, reorderCollections, getCollectionProducts, setCollectionProducts, listCollections, searchAdminProducts, getProductsByIds, getFilterOptions } from "./admin/collections.action"
import { listCatalogOptions, createCatalogOption, updateCatalogOption, toggleCatalogOption, deleteCatalogOption, reorderCatalogOptions } from "./admin/catalog.action"
import { limpiarImagenesHuerfanas, auditarCloudinary } from "./admin/limpieza.action";


export const server = {
    // server actions

    // Auth
    registerUser,
    confirmAccount,
    requestPasswordReset,
    resetPassword,
    logout,
    loginUser,
    
    // Products
    getProductsByPage,
    getProductBySlug,
    getInventoryStats,
    

    // Cart
    loadProductsFromCart,

    // Admin (Products)
    crateUpdateProduct,
    deleteProductImage,
    deleteProduct,
    getAllProductsWithImages,
    uploadVariantImage,
    deleteVariantImage,
    setProductCoverImage,
    toggleFeaturedProduct,
    getSalesStats,

    // Personalización (las usa la clienta en la tienda, sin sesión)
    uploadCustomizationImage,
    deleteCustomizationImage,
    uploadEngravingImage,
    deleteEngravingImage,

    // Mantenimiento
    limpiarImagenesHuerfanas,
    auditarCloudinary,

    // Admin Users
    getAllUsers,
    getAdminNotifications,
    updateUserRole,

    // Admin Client
    updateClient,
    getClientById,
    getAllClients,
    updateClientBalance,

    // Paypal
    createPaypalOrder,
    capturePaypalOrder,

    // Newsletter
    subscribeToNewsletter,
    confirmNewsletter,

    // Contacto
    sendContactForm,

    // Variants
    getVariantCombination,
    getGroupedProductVariants,
    createBatchVariants,
    generateVariantCombinations,
    updateCombinationStock,
    deleteVariant,
    deleteVariantGroup,
    updateVariant,
    updateVariantGroup,
    uploadCombinationImage,
    deleteCombinationImage,


    // Shipment
    createShippingLabel,
    trackShipment,
    getShippingRates,
    getUserShipments,
    updateOrderStatus,
    updateOrderShippingAddress,
    updateShippingAddress,
    getUserProfile,
    updateUserProfile,
    getUserProfileByEmail,

// Collections
    listCollections,
    createCollection,
    updateCollection,
    toggleCollection,
    deleteCollection,
    reorderCollections,
    getCollectionProducts,
    setCollectionProducts,
    searchAdminProducts,
    getProductsByIds,
    getFilterOptions,

    // Catalogos editables (materiales y tipos de joya)
    listCatalogOptions,
    createCatalogOption,
    updateCatalogOption,
    toggleCatalogOption,
    deleteCatalogOption,
    reorderCatalogOptions,

}