package locales

func init() {
	catalog, err := windowsCatalog()
	if err != nil {
		panic(err)
	}
	// Generated helpers and retained messages both use Catalog dynamically.
	Catalog = catalog
}
