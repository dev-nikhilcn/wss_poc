// Portal-style company list TDL (CP_CompanyList). Used by GET /api/agents/:id/companies.
const COMPANY_LIST_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
	<HEADER>
		<VERSION>1</VERSION>
		<TALLYREQUEST>Export</TALLYREQUEST>
		<TYPE>Data</TYPE>
		<ID>CP_CompanyList</ID>
	</HEADER>
	<BODY>
		<DESC>
			<STATICVARIABLES>
				<EXPORTFLAG>YES</EXPORTFLAG>
				<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
			</STATICVARIABLES>
			<TDL>
				<TDLMESSAGE>
					<REPORT NAME="CP_CompanyList">
						<FORMS>CP_CompanyList</FORMS>
					</REPORT>
					<FORM NAME="CP_CompanyList">
						<PARTS>CP_CompanyList</PARTS>
					</FORM>
					<PART NAME="CP_CompanyList">
						<LINE>CP_CompanyList</LINE>
						<REPEAT>CP_CompanyList : CP_CompanyColl</REPEAT>
						<SCROLLED>Vertical</SCROLLED>
					</PART>
					<LINE NAME="CP_CompanyList">
						<XMLTAG>COMPANY</XMLTAG>
						<LEFTFIELDS>CP_Temp1, CP_Temp2, CP_Temp3, CP_Temp4, CP_Temp5</LEFTFIELDS>
						<LEFTFIELDS>CP_Temp6, CP_Temp7, CP_Temp8, CP_Temp9, CP_Temp10</LEFTFIELDS>
						<LEFTFIELDS>CP_Temp11, CP_Temp12, CP_Temp13, CP_Temp14, CP_Temp15</LEFTFIELDS>
						<LEFTFIELDS>CP_Temp16</LEFTFIELDS>
						<LOCAL>Field : CP_Temp1  : Set as : $NAME</LOCAL>
						<LOCAL>Field : CP_Temp2  : Set as : $GUID</LOCAL>
						<LOCAL>Field : CP_Temp3  : Set as : $$FullListEX:'|':ADDRESS:$ADDRESS</LOCAL>
						<LOCAL>Field : CP_Temp4  : Set as : $PINCODE</LOCAL>
						<LOCAL>Field : CP_Temp5 : Set as : IF $$isSysName:$STATENAME THEN '' ELSE $STATENAME</LOCAL>
						<LOCAL>Field : CP_Temp6 : Set as : IF $$isSysName:$COUNTRYNAME THEN '' ELSE $COUNTRYNAME</LOCAL>
						<LOCAL>Field : CP_Temp7 : Set as : $EMAIL</LOCAL>
						<LOCAL>Field : CP_Temp8 : Set as : $PHONENUMBER</LOCAL>
						<LOCAL>Field : CP_Temp9 : Set as : $MOBILENUMBERS</LOCAL>
						<LOCAL>Field : CP_Temp10 : Set as : $CP_GSTINNumber</LOCAL>
						<LOCAL>Field : CP_Temp11 : Set as : $STARTINGFROM</LOCAL>
						<LOCAL>Field : CP_Temp12 : Set as : $BOOKSFROM</LOCAL>
						<LOCAL>Field : CP_Temp13 : Set as : $$Licenseinfo:SerialNumber</LOCAL>
						<LOCAL>Field : CP_Temp14 : Set as : $LastVoucherDate</LOCAL>
						<LOCAL>Field : CP_Temp15 : Set as : $AltVCHID</LOCAL>
						<LOCAL>Field : CP_Temp16 : Set as : $CP_TotalVouchers</LOCAL>
						<LOCAL>Field : CP_Temp1  : XMLTag : "NAME"</LOCAL>
						<LOCAL>Field : CP_Temp2  : XMLTag : "GUID"</LOCAL>
						<LOCAL>Field : CP_Temp3  : XMLTag : "ADDRESS"</LOCAL>
						<LOCAL>Field : CP_Temp4  : XMLTag : "PINCODE"</LOCAL>
						<LOCAL>Field : CP_Temp5  : XMLTag : "STATENAME"</LOCAL>
						<LOCAL>Field : CP_Temp6  : XMLTag : "COUNTRYNAME"</LOCAL>
						<LOCAL>Field : CP_Temp7  : XMLTag : "EMAIL"</LOCAL>
						<LOCAL>Field : CP_Temp8  : XMLTag : "PHONENUMBER"</LOCAL>
						<LOCAL>Field : CP_Temp9  : XMLTag : "MOBILENUMBERS"</LOCAL>
						<LOCAL>Field : CP_Temp10  : XMLTag : "GSTINNO"</LOCAL>
						<LOCAL>Field : CP_Temp11 : XMLTag : "STARTINGFROM"</LOCAL>
						<LOCAL>Field : CP_Temp12 : XMLTag : "BOOKSFROM"</LOCAL>
						<LOCAL>Field : CP_Temp13 : XMLTag : "TALLYSLNO"</LOCAL>
						<LOCAL>Field : CP_Temp14 : XMLTag : "LASTVOUCHERDATE"</LOCAL>
						<LOCAL>Field : CP_Temp15 : XMLTag : "ALTVCHID"</LOCAL>
						<LOCAL>Field : CP_Temp16 : XMLTag : "TOTALVOUCHERS"</LOCAL>
					</LINE>
					<FIELD NAME="CP_Temp1"></FIELD>
					<FIELD NAME="CP_Temp2"></FIELD>
					<FIELD NAME="CP_Temp3"></FIELD>
					<FIELD NAME="CP_Temp4"></FIELD>
					<FIELD NAME="CP_Temp5"></FIELD>
					<FIELD NAME="CP_Temp6"></FIELD>
					<FIELD NAME="CP_Temp7"></FIELD>
					<FIELD NAME="CP_Temp8"></FIELD>
					<FIELD NAME="CP_Temp9"></FIELD>
					<FIELD NAME="CP_Temp10"></FIELD>
					<FIELD NAME="CP_Temp11"></FIELD>
					<FIELD NAME="CP_Temp12"></FIELD>
					<FIELD NAME="CP_Temp13"></FIELD>
					<FIELD NAME="CP_Temp14"></FIELD>
					<FIELD NAME="CP_Temp15"></FIELD>
					<FIELD NAME="CP_Temp16"></FIELD>
					<COLLECTION NAME="CP_CompanyColl">
						<TYPE>COMPANY</TYPE>
						<Method>CP_GSTINNumber : $$CP_GSTINNumber:$NAME</Method>
						<Method>CP_TotalVouchers : $$CP_TotalVouchers:$NAME</Method>
						<FETCH>NAME, GUID</FETCH>
					</COLLECTION>
					<Function NAME="CP_GSTINNumber">
						<Parameter>SVCURRENTCOMPANY : String</Parameter>
						<Returns>String</Returns>
						<Action>0000 : Return : @@CmpGSTINNumber</Action>
					</Function>
					<Function NAME="CP_TotalVouchers">
						<Parameter>SVCURRENTCOMPANY : String</Parameter>
						<Returns>Number</Returns>
						<Action>0000 : Return : $$FromValue:$BOOKSFROM:$$ToValue:$LastVoucherDate:$$CollNumTotal:VoucherType:$StatVal</Action>
					</Function>
				</TDLMESSAGE>
			</TDL>
		</DESC>
	</BODY>
</ENVELOPE>`;

module.exports = { COMPANY_LIST_XML };
