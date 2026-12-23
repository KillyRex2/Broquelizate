// src/components/products/ProductList.tsx
import type { ProductWithImages } from "@/interfaces";
import { ProductCard } from "./ProductCard";
import { FaBox } from "react-icons/fa";
import { IoReloadOutline } from "react-icons/io5";

// Extender la interfaz para propiedades opcionales
interface ExtendedProduct extends ProductWithImages {
  originalPrice?: number;
  isNew?: boolean;
  createdAt?: string | Date;
}

interface Props {
  products: ExtendedProduct[];
  showOutOfStock?: boolean;
}

// El orden y la forma de verlos se eligen en la barra de products.astro: el
// orden lo aplica el servidor y la vista es data-view en el contenedor.
export const ProductList = ({ products, showOutOfStock = false }: Props) => {
  // Filter products
  const filteredProducts = showOutOfStock
    ? products
    : products.filter((p) => p.stock > 0);

  return (
    <div className="product-list-wrapper">
      {/* Products Grid */}
      {filteredProducts.length > 0 ? (
        <div className="products-grid">
          {filteredProducts.map((product, index) => (
            <ProductCard key={product.slug} product={product} index={index} />
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-icon">
            <FaBox />
          </div>
          <h3 className="empty-title">No encontramos productos</h3>
          <p className="empty-description">
            No hay productos que coincidan con los filtros seleccionados.
            <br />
            Intenta ajustar tu búsqueda o limpiar los filtros.
          </p>
          <a href="/products" className="empty-btn">
            <IoReloadOutline />
            <span>Limpiar filtros</span>
          </a>
        </div>
      )}

      <style>{`
        .product-list-wrapper {
          width: 100%;
        }

        /* Products Grid */
        .products-grid {
          display: grid;
          gap: 28px;
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }

        @media (max-width: 640px) {
          .products-grid {
            gap: 12px;
          }
        }

        @media (min-width: 1024px) {
          .products-grid {
            grid-template-columns: repeat(3, minmax(0, 1fr));
          }
        }

        [data-view="list"] .products-grid {
          grid-template-columns: minmax(0, 1fr);
          gap: 12px;
        }

        /* Empty State */
        .empty-state {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          padding: 100px 32px;
          background: #fff;
          border-radius: 28px;
          border: 1px solid rgba(0, 0, 0, 0.05);
          box-shadow: 0 4px 24px rgba(0, 0, 0, 0.04);
        }

        .empty-icon {
          width: 100px;
          height: 100px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: linear-gradient(135deg, rgba(234, 179, 8, 0.15), rgba(245, 158, 11, 0.08));
          border-radius: 50%;
          color: #b45309;
          font-size: 2.5rem;
          margin-bottom: 28px;
          animation: pulse 2s ease-in-out infinite;
        }

        @keyframes pulse {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.05); }
        }

        .empty-title {
          font-size: 1.75rem;
          font-weight: 800;
          color: #111;
          margin-bottom: 16px;
          letter-spacing: -0.02em;
        }

        .empty-description {
          font-size: 1.05rem;
          color: #666;
          line-height: 1.7;
          max-width: 420px;
          margin-bottom: 36px;
        }

        .empty-btn {
          display: inline-flex;
          align-items: center;
          gap: 12px;
          padding: 16px 32px;
          background: linear-gradient(135deg, #111 0%, #222 100%);
          border-radius: 16px;
          color: #fff;
          font-size: 1rem;
          font-weight: 700;
          text-decoration: none;
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
          box-shadow: 0 4px 20px rgba(0, 0, 0, 0.15);
        }

        .empty-btn:hover {
          background: linear-gradient(135deg, #eab308 0%, #f59e0b 100%);
          color: #000;
          transform: translateY(-3px);
          box-shadow: 0 12px 30px rgba(234, 179, 8, 0.35);
        }

      `}</style>
    </div>
  );
};