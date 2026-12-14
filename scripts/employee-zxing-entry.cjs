// Build-only entry; versions pinned to JARD production.
const {BrowserMultiFormatReader}=require('@zxing/browser');
const {BarcodeFormat,DecodeHintType}=require('@zxing/library');
window.BatcoEmployeeZXing={BrowserMultiFormatReader,BarcodeFormat,DecodeHintType};
