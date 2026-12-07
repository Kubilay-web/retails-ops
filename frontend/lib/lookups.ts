"use client";

// Formlarda ve filtrelerde kullanılan listeler: hepsi veritabanından gelir (sabit liste yok).
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export type DbWarehouse = { id: number; name: string; city: string | null };

export function useWarehouses() {
  const [warehouses, setWarehouses] = useState<DbWarehouse[]>([]);
  useEffect(() => {
    let ignore = false;
    api
      .get<DbWarehouse[]>("/warehouses")
      .then((w) => !ignore && setWarehouses(w))
      .catch(() => {});
    return () => {
      ignore = true;
    };
  }, []);
  return warehouses;
}

// Ürünlerin kategorileri (tekrarsız, alfabetik)
export function useCategories() {
  const [categories, setCategories] = useState<string[]>([]);
  useEffect(() => {
    let ignore = false;
    api
      .get<{ category: string }[]>("/products")
      .then((p) => !ignore && setCategories([...new Set(p.map((x) => x.category))].sort((a, b) => a.localeCompare(b, "tr"))))
      .catch(() => {});
    return () => {
      ignore = true;
    };
  }, []);
  return categories;
}

// Tekrarsız değerler (ör. siparişlerden müşteri e-postaları)
export const uniq = (values: (string | null | undefined)[]) =>
  [...new Set(values.filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, "tr"));
