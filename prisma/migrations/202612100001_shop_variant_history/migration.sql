ALTER TABLE "ShopProduct" ADD COLUMN "variantHistory" TEXT NOT NULL DEFAULT '{}';
UPDATE "ShopProduct" SET "variantHistory" = COALESCE((SELECT json_group_object(json_extract(value,'$.code'),json_extract(value,'$.label')) FROM json_each("ShopProduct"."variants")), '{}');
