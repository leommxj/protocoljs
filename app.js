var inputEdit = ace.edit("inputEdit");
inputEdit.setTheme("ace/theme/monokai");
inputEdit.session.setMode("ace/mode/c_cpp");
inputEdit.setOptions({fontFamily: "JetBrains Mono", fontSize: "12px"});
inputEdit.setValue("Type:8,Code:8,Checksum:16,Identifier:16,Sequence Number:16,Data:64");
inputEdit.clearSelection();

var resultEdit = ace.edit("resultEdit");
resultEdit.setTheme("ace/theme/monokai");
resultEdit.setOptions({fontFamily: "JetBrains Mono", fontSize: "12px"});
resultEdit.setValue("Generated ASCII art will be displayed here");
resultEdit.setReadOnly(true);

var protocolEdit = ace.edit("protocolEdit");
protocolEdit.setTheme("ace/theme/monokai");
protocolEdit.session.setMode("ace/mode/text");
protocolEdit.setOptions({fontFamily: "JetBrains Mono", fontSize: "12px"});
protocolEdit.setValue("Type:8,Code:8,Checksum:16,Identifier:16,Sequence Number:16,Data:64");
protocolEdit.clearSelection();
protocolEdit.setReadOnly(true);

var wellKnownSelect = document.getElementById("wellKnownSelect");
for (var k in protocoljs.specs){
	var new_option = document.createElement("option");
	new_option.text = k;
	wellKnownSelect.add(new_option)
}

var langSelect = document.getElementById("langSelect");
for(var k in protocoljs.ctype_len){
	var new_option = document.createElement("option");
	new_option.text = "C Struct - " + k;
	new_option.value = k;
	langSelect.add(new_option);
}

var parseBtn = document.getElementById("parseBtn");
var clearBtn = document.getElementById("clearBtn");
var autoRun = document.getElementById("autoRun");
var numbersSelect = document.getElementById("numbersSelect");
var bitsInput = document.getElementById("bitsInput");
var labelMinInput = document.getElementById("labelMinInput");
var endianSelect = document.getElementById("endianSelect");
var rangeStyleSelect = document.getElementById("rangeStyleSelect");
var fieldTableBody = document.querySelector("#fieldTable tbody");
var parseStatus = document.getElementById("parseStatus");

function buildSpecWithOptions(spec){
	var parts = spec.split("?");
	var base = parts[0];
	var optMap = {};
	if(parts[1]){
		parts[1].split(",").forEach(function(pair){
			var kv = pair.split("=");
			if(kv.length === 2){
				optMap[kv[0]] = kv[1];
			}
		});
	}
	optMap.bits = bitsInput.value;
	optMap.numbers = numbersSelect.value;
	optMap.labelmin = labelMinInput.value;
	var opts = [];
	["bits","numbers","labelmin"].forEach(function(key){
		opts.push(key + "=" + optMap[key]);
		delete optMap[key];
	});
	for(var key in optMap){
		opts.push(key + "=" + optMap[key]);
	}
	return base + "?" + opts.join(",");
}

function renderFields(){
	var fields = protocoljs.getFields();
	fieldTableBody.innerHTML = "";
	for(var i=0;i<fields.length;i++){
		var row = document.createElement("tr");
		var name = fields[i].name || "(unnamed)";
		var bits = fields[i].bits;
		var bitOffset = fields[i].bitOffset;
		var byteOffset = Math.floor(bitOffset / 8);
		var rangeLabel = RangeFormatter.formatRangeExpression(bitOffset, bits, endianSelect.value, rangeStyleSelect.value);
		row.innerHTML = "<td>" + name + "</td>" +
			"<td>" + bits + "</td>" +
			"<td>" + bitOffset + "</td>" +
			"<td>" + byteOffset + "</td>" +
			"<td><code>" + rangeLabel + "</code></td>";
		fieldTableBody.appendChild(row);
	}
}

function go(){
	var inputText = inputEdit.session.getValue();
	var lang = langSelect.selectedOptions[0].value;
	try{
		if(lang == "proto_desc"){
			protocolEdit.session.setValue(inputText);
			var spec = buildSpecWithOptions(inputText);
			protocoljs.parse(spec);
		}else{
			var protoText = protocoljs.fromCStruct(inputText, lang);
			if(protoText == null){
				parseStatus.textContent = "C struct parse failed. Check syntax or unsupported types.";
				return;
			}
			protocolEdit.session.setValue(protoText);
			var spec = buildSpecWithOptions(protoText);
			protocoljs.parse(spec);
		}
		resultEdit.session.setValue(protocoljs.toString());
		renderFields();
		parseStatus.textContent = "Parsed successfully.";
	}catch(err){
		parseStatus.textContent = "Parse error: " + err;
	}
}

function select_well_known(){
	var _proto = wellKnownSelect.selectedOptions[0].text;
	inputEdit.session.setValue(protocoljs.specs[_proto]);
	protocolEdit.session.setValue(protocoljs.specs[_proto]);
	var spec = buildSpecWithOptions(protocoljs.specs[_proto]);
	protocoljs.parse(spec);
	resultEdit.session.setValue(protocoljs.toString());
	renderFields();
	parseStatus.textContent = "Loaded well-known protocol.";
}

function debounce(fn, delay){
	var t = null;
	return function(){
		clearTimeout(t);
		var args = arguments;
		t = setTimeout(function(){ fn.apply(null, args); }, delay);
	};
}

var autoParse = debounce(function(){
	if(autoRun.checked){
		go();
	}
}, 400);

inputEdit.session.on("change", autoParse);
bitsInput.addEventListener("input", autoParse);
numbersSelect.addEventListener("change", autoParse);
labelMinInput.addEventListener("input", autoParse);
endianSelect.addEventListener("change", autoParse);
rangeStyleSelect.addEventListener("change", autoParse);
parseBtn.addEventListener("click", go);
	clearBtn.addEventListener("click", function(){
		inputEdit.setValue("");
		protocolEdit.setValue("");
		resultEdit.setValue("");
		fieldTableBody.innerHTML = "";
		parseStatus.textContent = "Cleared.";
	});

go();

window.onerror = function(message, source, lineno, colno, error) {
	alert(message + error);
};

// Expose to global scope for inline HTML handlers
window.select_well_known = select_well_known;
