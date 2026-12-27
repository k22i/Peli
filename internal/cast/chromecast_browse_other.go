//go:build !darwin

package cast

var browseChromecasts browseFunc = mdnsBrowse
