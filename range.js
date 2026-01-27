(function(root){
	function formatRangeExpression(bitOffset, bits, endian, style){
		var byteStart = Math.floor(bitOffset / 8);
		var bitEnd = bitOffset + bits;
		var byteEnd = Math.ceil(bitEnd / 8);
		var slice = "x[" + byteStart + ":" + byteEnd + "]";
		var byteLen = byteEnd - byteStart;
		var startBitInSlice = bitOffset - (byteStart * 8);
		if(bits % 8 === 0 && startBitInSlice === 0){
			if(style === "python"){
				return slice;
			}
			return formatAlignedC(byteStart, byteLen, endian);
		}
		var shift = computeShift(startBitInSlice, bits, byteLen, endian);
		var mask = maskHex(bits);
		if(style === "python"){
			return "((int.from_bytes(" + slice + ", \"" + endian + "\") >> " + shift + ") & " + mask + ")";
		}
		return "((" + formatReadC(byteStart, byteLen, endian) + " >> " + shift + ") & " + mask + ")";
	}

	function formatAlignedC(byteStart, byteLen, endian){
		if(byteLen === 1){
			return "x[" + byteStart + "]";
		}
		return formatReadC(byteStart, byteLen, endian);
	}

	function formatReadC(byteStart, byteLen, endian){
		return buildBitConcat(byteStart, byteLen, endian);
	}

	function computeShift(startBitInSlice, bits, byteLen, endian){
		if(endian === "little"){
			return startBitInSlice;
		}
		return (byteLen * 8) - (startBitInSlice + bits);
	}

	function maskHex(bits){
		if(bits <= 0){
			return "0x0";
		}
		var mask = (1n << BigInt(bits)) - 1n;
		return "0x" + mask.toString(16);
	}

	function buildBitConcat(byteStart, byteLen, endian){
		var parts = [];
		for(var i=0;i<byteLen;i++){
			var idx = byteStart + i;
			var shift = endian === "little" ? (8 * i) : (8 * (byteLen - 1 - i));
			var piece = "(x[" + idx + "] << " + shift + ")";
			parts.push(piece);
		}
		return "(" + parts.join(" | ") + ")";
	}

	var api = {
		formatRangeExpression: formatRangeExpression,
		computeShift: computeShift,
		maskHex: maskHex,
		buildBitConcat: buildBitConcat
	};

	if(typeof module !== "undefined" && module.exports){
		module.exports = api;
	} else {
		root.RangeFormatter = api;
	}
})(this);
